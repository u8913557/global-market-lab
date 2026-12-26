// engine/signal-lights — 燈號引擎 v1 與 v2 候選規則（P2 自 engine.ts 拆出）。
import { type Bars, fmtN, fmtPctN } from "./foundation";
import { bbandsSeries, macdSeries, rsiSeries, smaSeries, stochSeries } from "./indicators";

// ---------------------------------------------------------------------------
// 1b. Signal lights （燈號引擎 v1, added 2026-12-09, Phase 1)
//
// Market-agnostic: eats daily OHLCV bars only and reuses the
// indicator factory above (SMA / RSI / MACD / Bollinger / KD) — no
// new indicator math. Rules per the research report
// (us-signal-lights-research.md §3.2/§3.3/§5.3/§7, appendix 10.2):
// checks run IN ORDER, first match wins —
//   1. bottom_watch （抄底觀察）: oversold (%b < 0.15 or RSI < 30 or
//      K < 20) AND deep pullback (60-session high drawdown <= -15%
//      or 20-session return <= -10%) AND NOT in an uptrend. This is
//      an observation flag only, never a buy signal.
//   2. avoid （避開）: close < MA20 < MA60 AND (MACD bearish or
//      RSI < 45) AND 20-session return < 0.
//   3. buy （買進）: all six — close > MA20 and > MA60; MA20 > MA60
//      or (MA20 5-session slope >= +2% and close > MA60); MACD
//      DIF > 0 and DIF > DEA; RSI in [50, 75); %b in [0.5, 1.05];
//      20-session return > 0.
//   4. watch （觀望）: everything else.
// Fewer than 60 bars (MA60 undefined) -> "insufficient" （資料不足）.
//
// v2 candidate structures (added 2026-12-13, user: 「修規則 +
// 計分方式 燈號也只是參考 不要太離譜即可」): the v1 replay showed
// the buy leg is fine but avoid is a counter-indicator (it fires
// after a fall that then rebounds) and bottom_watch's rebound
// test is too strict, and tuning %b/RSI caps in-sample never won
// out-of-sample — so the fix is structural, not parametric.
// SIGNAL_LIGHT_THRESHOLDS values are NOT changed. Three
// pre-declared candidates, each adding a 跌勢延續確認 (downtrend-
// continuation confirmation) to the avoid leg and relaxing the
// bottom_watch rebound SCORING (window / downside barrier; the
// bottom light itself is unchanged):
//   v2a 避開加「近 5 日報酬 < 0」；抄底反彈窗口 10 → 15 日
//       （+5% 先到、未先破 −5%）。
//   v2b 避開加「收盤跌破前 20 日收盤低點」；抄底窗口維持 10 日、
//       容忍中途小幅破底（先破 −7.5% 才算錯）。
//   v2c 避開加「近 5 日報酬 < 0 且 MA20 五日斜率 < 0」（動能＋趨勢
//       雙確認；不用「或／且新低」——跌破前 20 日低點必然近 5 日
//       報酬為負，與 v2a/v2b 巢狀等同，測不到不同結構）；
//       抄底窗口 15 日且容忍破 −7.5%。
// Candidates are selected on the replay's in-sample segment and
// must beat v1 on the out-of-sample segment before the daily
// writer switches a market to v2 (see actions.ts); until then
// computeSignalLight defaults to v1 exactly as shipped.
// ---------------------------------------------------------------------------

export type SignalRuleCandidateKey = "v2a" | "v2b" | "v2c";
/** "v1" = shipped rules; a candidate key = that v2 structure. */
export type SignalRuleKey = "v1" | SignalRuleCandidateKey;

export type SignalRuleCandidate = {
  key: SignalRuleCandidateKey;
  label: string;
  /** Extra condition the avoid leg must also satisfy. */
  avoidConfirm: "ret5" | "newLow20" | "ret5AndMa20Slope";
  avoidRule: string;
  /** bottom_watch rebound scoring: sessions allowed to reach +5%. */
  bottomWindow: number;
  /** bottom_watch downside barrier (%): breaking it first = wrong. */
  bottomDownPct: number;
  bottomRule: string;
};

export const SIGNAL_RULE_CANDIDATES: SignalRuleCandidate[] = [
  {
    key: "v2a",
    label: "候選 A（近 5 日仍跌＋反彈窗口 15 日）",
    avoidConfirm: "ret5",
    avoidRule: "避開另加跌勢延續確認：近 5 日報酬 < 0（近一週仍在跌）。",
    bottomWindow: 15,
    bottomDownPct: -5,
    bottomRule: "抄底反彈判定放寬窗口：15 個交易日內先反彈 +5%（中途未先破 −5%）算對。",
  },
  {
    key: "v2b",
    label: "候選 B（跌破前 20 日低點＋容忍小幅破底）",
    avoidConfirm: "newLow20",
    avoidRule: "避開另加跌勢延續確認：收盤跌破前 20 日收盤低點（創 20 日新低）。",
    bottomWindow: 10,
    bottomDownPct: -7.5,
    bottomRule: "抄底反彈判定容忍小幅破底：10 個交易日內先反彈 +5%（中途未先破 −7.5%）算對。",
  },
  {
    key: "v2c",
    label: "候選 C（動能＋趨勢雙確認＋窗口與破底雙放寬）",
    avoidConfirm: "ret5AndMa20Slope",
    avoidRule:
      "避開另加跌勢延續雙確認：近 5 日報酬 < 0 且 MA20 五日斜率 < 0（近一週仍跌、且月線本身還在下彎）。",
    bottomWindow: 15,
    bottomDownPct: -7.5,
    bottomRule:
      "抄底反彈判定雙放寬：15 個交易日內先反彈 +5%（中途未先破 −7.5%）算對。",
  },
];

export function signalRuleCandidate(
  key: SignalRuleKey,
): SignalRuleCandidate | null {
  return SIGNAL_RULE_CANDIDATES.find((c) => c.key === key) ?? null;
}

/** Whether one day's snapshot passes a candidate's avoid-leg
 *  downtrend-continuation confirmation. */
export function avoidConfirmationPassed(
  candidate: SignalRuleCandidate,
  ret5: number,
  isNew20Low: boolean,
  ma20Slope5: number,
): boolean {
  if (candidate.avoidConfirm === "ret5") return ret5 < 0;
  if (candidate.avoidConfirm === "newLow20") return isNew20Low;
  return ret5 < 0 && ma20Slope5 < 0;
}

export const SIGNAL_LIGHT_THRESHOLDS = {
  maFast: 20,
  maSlow: 60,
  /** MA20 slope window (sessions) and its fast-reclaim threshold (%). */
  maSlopeWindow: 5,
  maSlopeMinPct: 2,
  rsiPeriod: 14,
  rsiBuyMin: 50,
  rsiBuyMax: 75,
  rsiOversold: 30,
  rsiWeak: 45,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  bbPeriod: 20,
  bbMult: 2,
  pctBBuyMin: 0.5,
  pctBBuyMax: 1.05,
  pctBBottomMax: 0.15,
  kdPeriod: 9,
  kdKSmooth: 3,
  kdDSmooth: 3,
  kOversold: 20,
  retWindow: 20,
  ddWindow: 60,
  ddBottomPct: -15,
  retBottomPct: -10,
  minBars: 60,
} as const;

export type SignalLightKind =
  | "buy"
  | "watch"
  | "avoid"
  | "bottom_watch"
  | "insufficient";

export type SignalCondition = {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
};

export type SignalConditionGroup = {
  light: Exclude<SignalLightKind, "insufficient">;
  label: string;
  /** How the group's conditions combine (the rule's own wording). */
  rule: string;
  matched: boolean;
  conditions: SignalCondition[];
};

export type SignalIndicators = {
  close: number;
  ma20: number;
  ma60: number;
  ma20Slope5: number;
  rsi: number;
  dif: number;
  dea: number;
  hist: number;
  pctB: number;
  k: number;
  d: number;
  ret20: number;
  dd60: number;
  /** 5-session return % (v2 avoid confirmation input). */
  ret5: number;
  /** Lowest close of the 20 sessions before today. */
  prior20LowClose: number;
  /** Today's close is below that prior-20-session low. */
  isNew20Low: boolean;
  trendUp: boolean;
  trendDown: boolean;
  macdBull: boolean;
  macdBear: boolean;
};

export type SignalLightResult = {
  light: SignalLightKind;
  /** Rule version this light was computed under (v1 / v2). */
  ruleVersion: "v1" | "v2";
  /** v2 candidate key when ruleVersion is "v2", else null. */
  candidateKey: SignalRuleCandidateKey | null;
  /** Session date of the last bar (the light's basis date). */
  date: string | null;
  barsUsed: number;
  indicators: SignalIndicators | null;
  /** One group per candidate light, in evaluation order. */
  groups: SignalConditionGroup[];
};


/**
 * Full-series indicator columns for the signal light, computed ONCE
 * per bar series. Every underlying series function is causal (the
 * value at index i depends only on bars <= i: forwardFillFinite,
 * SMA/EMA/RSI/MACD/KD seeding and recursion, and the Bollinger
 * sliding sums with their fixed rebase schedule all run strictly
 * forward), so reading index i of the full series is bit-identical
 * to recomputing on the prefix bars[0..i] — which is what the
 * replay used to do for every signal day (O(n^2) per ticker).
 * Deliberately NOT routed through IndicatorFactory: its content
 * fingerprint is O(n) per call and every distinct prefix would
 * miss the cache anyway; computing each column once over the full
 * series is the actual fix.
 */
export type SignalIndicatorSeries = {
  dates: string[];
  close: Float64Array;
  ma20: Float64Array;
  ma60: Float64Array;
  rsi: Float64Array;
  dif: Float64Array;
  dea: Float64Array;
  hist: Float64Array;
  pctB: Float64Array;
  k: Float64Array;
  d: Float64Array;
};

export function computeSignalIndicators(bars: Bars): SignalIndicatorSeries {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  const macd = macdSeries(bars.close, T.macdFast, T.macdSlow, T.macdSignal);
  const stoch = stochSeries(
    bars.high,
    bars.low,
    bars.close,
    T.kdPeriod,
    T.kdKSmooth,
    T.kdDSmooth,
  );
  return {
    dates: bars.dates,
    close: bars.close,
    ma20: smaSeries(bars.close, T.maFast),
    ma60: smaSeries(bars.close, T.maSlow),
    rsi: rsiSeries(bars.close, T.rsiPeriod),
    dif: macd.dif,
    dea: macd.dea,
    hist: macd.hist,
    pctB: bbandsSeries(bars.close, T.bbPeriod, T.bbMult).pctB,
    k: stoch.k,
    d: stoch.d,
  };
}

/** Trailing `period`-bar return % at index i, O(1): exactly the
 *  value returnsSeries(close, period)[i] would carry (same finite /
 *  zero-base guards), without allocating the whole column. */
function trailingReturnAt(
  close: Float64Array,
  i: number,
  period: number,
): number {
  if (i < period) return NaN;
  const base = close[i - period] ?? NaN;
  const cur = close[i] ?? NaN;
  return Number.isFinite(base) && Number.isFinite(cur) && base !== 0
    ? (cur / base - 1) * 100
    : NaN;
}

export function computeSignalLight(
  bars: Bars,
  rule: SignalRuleKey = "v1",
): SignalLightResult {
  return signalLightAt(
    computeSignalIndicators(bars),
    bars.close.length - 1,
    rule,
  );
}

/**
 * The signal light as of bar index `i` of a precomputed indicator
 * series — identical to computeSignalLight on the prefix ending at
 * i (see computeSignalIndicators for why), so a day-by-day replay
 * computes the columns once and reads each day off them.
 */
export function signalLightAt(
  series: SignalIndicatorSeries,
  i: number,
  rule: SignalRuleKey = "v1",
): SignalLightResult {
  const T = SIGNAL_LIGHT_THRESHOLDS;
  const candidate = signalRuleCandidate(rule);
  const barsUsed = i + 1;
  const date = i >= 0 ? (series.dates[i] ?? null) : null;
  const insufficient: SignalLightResult = {
    light: "insufficient",
    ruleVersion: candidate ? "v2" : "v1",
    candidateKey: candidate?.key ?? null,
    date,
    barsUsed,
    indicators: null,
    groups: [],
  };
  if (barsUsed < T.minBars) return insufficient;
  const close = series.close[i] ?? NaN;
  const ma20 = series.ma20[i] ?? NaN;
  const ma60 = series.ma60[i] ?? NaN;
  const ma20Prev = series.ma20[i - T.maSlopeWindow] ?? NaN;
  const rsi = series.rsi[i] ?? NaN;
  const dif = series.dif[i] ?? NaN;
  const dea = series.dea[i] ?? NaN;
  const hist = series.hist[i] ?? NaN;
  const pctB = series.pctB[i] ?? NaN;
  const k = series.k[i] ?? NaN;
  const d = series.d[i] ?? NaN;
  const ret20 = trailingReturnAt(series.close, i, T.retWindow);
  const ma20Slope5 =
    Number.isFinite(ma20) && Number.isFinite(ma20Prev) && ma20Prev !== 0
      ? (ma20 / ma20Prev - 1) * 100
      : NaN;
  let high60 = NaN;
  for (let j = Math.max(0, i - T.ddWindow + 1); j <= i; j++) {
    const c = series.close[j] ?? NaN;
    if (Number.isFinite(c) && (!Number.isFinite(high60) || c > high60)) {
      high60 = c;
    }
  }
  const dd60 =
    Number.isFinite(close) && Number.isFinite(high60) && high60 > 0
      ? (close / high60 - 1) * 100
      : NaN;
  const ret5 = trailingReturnAt(series.close, i, 5);
  let prior20LowClose = NaN;
  for (let j = Math.max(0, i - 20); j < i; j++) {
    const c = series.close[j] ?? NaN;
    if (
      Number.isFinite(c) &&
      (!Number.isFinite(prior20LowClose) || c < prior20LowClose)
    ) {
      prior20LowClose = c;
    }
  }
  const isNew20Low =
    Number.isFinite(close) &&
    Number.isFinite(prior20LowClose) &&
    close < prior20LowClose;
  const all = [
    close,
    ma20,
    ma60,
    ma20Slope5,
    rsi,
    dif,
    dea,
    pctB,
    k,
    ret20,
    dd60,
    ret5,
    prior20LowClose,
  ];
  if (!all.every((v) => Number.isFinite(v))) return insufficient;

  const trendUp = close > ma20 && ma20 > ma60;
  const trendDown = close < ma20 && ma20 < ma60;
  const macdBull = dif > 0 && dif > dea;
  const macdBear = dif < 0 && dif < dea;
  const indicators: SignalIndicators = {
    close,
    ma20,
    ma60,
    ma20Slope5,
    rsi,
    dif,
    dea,
    hist: Number.isFinite(hist) ? hist : dif - dea,
    pctB,
    k,
    d,
    ret20,
    dd60,
    ret5,
    prior20LowClose,
    isNew20Low,
    trendUp,
    trendDown,
    macdBull,
    macdBear,
  };

  const oversold =
    pctB < T.pctBBottomMax || rsi < T.rsiOversold || k < T.kOversold;
  const deepPullback = dd60 <= T.ddBottomPct || ret20 <= T.retBottomPct;
  const bottomMatched = oversold && deepPullback && !trendUp;
  const avoidBaseMatched =
    trendDown && (macdBear || rsi < T.rsiWeak) && ret20 < 0;
  // v2: the avoid leg additionally needs downtrend continuation —
  // not merely "already fell a lot" (the v1 counter-indicator).
  const avoidConfirmPassed = candidate
    ? avoidConfirmationPassed(candidate, ret5, isNew20Low, ma20Slope5)
    : true;
  const avoidMatched = avoidBaseMatched && avoidConfirmPassed;
  const buyTrendLeg =
    ma20 > ma60 || (ma20Slope5 >= T.maSlopeMinPct && close > ma60);
  const buyConditions: SignalCondition[] = [
    {
      key: "buy_above_ma",
      label: "收盤價站上 MA20 與 MA60",
      passed: close > ma20 && close > ma60,
      detail: `收盤 ${fmtN(close)}／MA20 ${fmtN(ma20)}／MA60 ${fmtN(ma60)}`,
    },
    {
      key: "buy_trend_leg",
      label: "MA20 > MA60，或 MA20 5 日斜率 ≥ +2% 且收盤價 > MA60（快速收復）",
      passed: buyTrendLeg,
      detail: `MA20 ${fmtN(ma20)} vs MA60 ${fmtN(ma60)}；MA20 5 日斜率 ${fmtPctN(ma20Slope5)}`,
    },
    {
      key: "buy_macd",
      label: "MACD 多頭（DIF > 0 且 DIF > DEA）",
      passed: macdBull,
      detail: `DIF ${fmtN(dif)}／DEA ${fmtN(dea)}`,
    },
    {
      key: "buy_rsi",
      label: `RSI 在 ${T.rsiBuyMin}–${T.rsiBuyMax} 區間`,
      passed: rsi >= T.rsiBuyMin && rsi < T.rsiBuyMax,
      detail: `RSI ${fmtN(rsi, 1)}`,
    },
    {
      key: "buy_pctb",
      label: `布林 %b 在 ${T.pctBBuyMin}–${T.pctBBuyMax} 區間`,
      passed: pctB >= T.pctBBuyMin && pctB <= T.pctBBuyMax,
      detail: `%b ${fmtN(pctB)}`,
    },
    {
      key: "buy_ret20",
      label: "20 日報酬為正",
      passed: ret20 > 0,
      detail: `20 日報酬 ${fmtPctN(ret20)}`,
    },
  ];
  const buyMatched = buyConditions.every((c) => c.passed);

  const groups: SignalConditionGroup[] = [
    {
      light: "bottom_watch",
      label: "抄底觀察",
      rule: "（%b < 0.15 或 RSI < 30 或 K < 20）且（60 日高點回落 ≤ −15% 或 20 日報酬 ≤ −10%），且非上升趨勢。觀察旗標，不是買進訊號。",
      matched: bottomMatched,
      conditions: [
        {
          key: "bottom_pctb",
          label: "布林 %b < 0.15（超賣・三選一）",
          passed: pctB < T.pctBBottomMax,
          detail: `%b ${fmtN(pctB)}`,
        },
        {
          key: "bottom_rsi",
          label: "RSI < 30（超賣・三選一）",
          passed: rsi < T.rsiOversold,
          detail: `RSI ${fmtN(rsi, 1)}`,
        },
        {
          key: "bottom_k",
          label: "KD 的 K < 20（超賣・三選一）",
          passed: k < T.kOversold,
          detail: `K ${fmtN(k, 1)}／D ${fmtN(d, 1)}`,
        },
        {
          key: "bottom_dd60",
          label: "60 日高點回落 ≤ −15%（深跌・二選一）",
          passed: dd60 <= T.ddBottomPct,
          detail: `回落 ${fmtPctN(dd60)}`,
        },
        {
          key: "bottom_ret20",
          label: "20 日報酬 ≤ −10%（深跌・二選一）",
          passed: ret20 <= T.retBottomPct,
          detail: `20 日報酬 ${fmtPctN(ret20)}`,
        },
        {
          key: "bottom_not_up",
          label: "非上升趨勢（收盤價 > MA20 且 MA20 > MA60 不成立）",
          passed: !trendUp,
          detail: trendUp ? "目前為上升趨勢" : "目前非上升趨勢",
        },
      ],
    },
    {
      light: "avoid",
      label: "避開",
      rule: candidate
        ? `收盤價 < MA20 < MA60，且（MACD 空頭或 RSI < 45），且 20 日報酬 < 0；${candidate.avoidRule}（規則 v2・${candidate.label}）`
        : "收盤價 < MA20 < MA60，且（MACD 空頭或 RSI < 45），且 20 日報酬 < 0。（規則 v1）",
      matched: avoidMatched,
      conditions: [
        {
          key: "avoid_close_below_ma20",
          label: "收盤價 < MA20",
          passed: close < ma20,
          detail: `收盤 ${fmtN(close)}／MA20 ${fmtN(ma20)}`,
        },
        {
          key: "avoid_ma20_below_ma60",
          label: "MA20 < MA60",
          passed: ma20 < ma60,
          detail: `MA20 ${fmtN(ma20)}／MA60 ${fmtN(ma60)}`,
        },
        {
          key: "avoid_macd_bear",
          label: "MACD 空頭（DIF < 0 且 DIF < DEA・二選一）",
          passed: macdBear,
          detail: `DIF ${fmtN(dif)}／DEA ${fmtN(dea)}`,
        },
        {
          key: "avoid_rsi_weak",
          label: "RSI < 45（動能弱・二選一）",
          passed: rsi < T.rsiWeak,
          detail: `RSI ${fmtN(rsi, 1)}`,
        },
        {
          key: "avoid_ret20",
          label: "20 日報酬 < 0",
          passed: ret20 < 0,
          detail: `20 日報酬 ${fmtPctN(ret20)}`,
        },
        ...(candidate
          ? [
              {
                key: "avoid_continuation",
                label: `跌勢延續確認（v2）：${
                  candidate.avoidConfirm === "ret5"
                    ? "近 5 日報酬 < 0"
                    : candidate.avoidConfirm === "newLow20"
                      ? "收盤跌破前 20 日收盤低點"
                      : "近 5 日報酬 < 0 且 MA20 五日斜率 < 0"
                }`,
                passed: avoidConfirmPassed,
                detail: `近 5 日報酬 ${fmtPctN(ret5)}；前 20 日收盤低點 ${fmtN(prior20LowClose)}（收盤 ${fmtN(close)}${isNew20Low ? "，已跌破" : "，未跌破"}）`,
              },
            ]
          : []),
      ],
    },
    {
      light: "buy",
      label: "買進",
      rule: "六條全要成立。",
      matched: buyMatched,
      conditions: buyConditions,
    },
    {
      light: "watch",
      label: "觀望",
      rule: "以上三組皆不符合時的預設燈號。",
      matched: !bottomMatched && !avoidMatched && !buyMatched,
      conditions: [],
    },
  ];

  const light: SignalLightKind = bottomMatched
    ? "bottom_watch"
    : avoidMatched
      ? "avoid"
      : buyMatched
        ? "buy"
        : "watch";
  return {
    light,
    ruleVersion: candidate ? "v2" : "v1",
    candidateKey: candidate?.key ?? null,
    date,
    barsUsed,
    indicators,
    groups,
  };
}
