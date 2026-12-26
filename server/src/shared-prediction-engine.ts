import {
  cachedDownload,
  fetchJson,
  parseNum,
  type TaifexReportRow,
} from "./shared-market-runtime";
import {
  IndicatorFactory,
  bbandsSeries,
  smaSeries,
} from "./engine";
import {
  FLAT_BAND,
  callOfP,
  clamp,
  outcomeClass,
  type IndexDay,
  type IntlIndexData,
  type IntlIndexDay,
  type IntlIndexDef,
  type MethodParams,
} from "./shared-model-params";
import {
  z,
} from "./runtime";
import {
  completedUsBars,
  type UsYearBar,
} from "./shared-international";

export type SharedChips = {
  date: string | null;
  foreignYi: number | null;
  trustYi: number | null;
  dealerYi: number | null;
  foreignTrustYi: number | null;
  marginDeltaLots: number | null;
  putCallOiRatio: number | null;
  putCallDate: string | null;
};

/** TAIFEX Put/Call OI ratio, one shared download (was inline in
 *  the 方法1 preview only). */
export async function loadPutCallRatio(): Promise<{
  oiRatio: number;
  date: string | null;
} | null> {
  try {
    const { value: rows } = await cachedDownload(
      "taifex-putcall:latest",
      "put_call_ratio",
      "期交所 PutCallRatio",
      30 * 60 * 1000,
      async () =>
        (await fetchJson(
          "https://openapi.taifex.com.tw/v1/PutCallRatio",
          15000,
        )) as Array<Record<string, string>>,
    );
    const latest = rows[0];
    const oiRatio = parseNum(latest?.["PutCallOIRatio%"]);
    if (oiRatio == null) return null;
    const rawDate = String(latest?.Date ?? "").replace(/[/-]/g, "");
    return {
      oiRatio,
      date:
        rawDate.length === 8
          ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
          : null,
    };
  } catch {
    return null;
  }
}

/** The one front-month rule for every futures consumer: highest
 *  一般-session volume, spread months (202701/202702) excluded. */
export function pickFrontMonthRow(
  rows: TaifexReportRow[],
  contract: string,
): TaifexReportRow | undefined {
  let front: TaifexReportRow | undefined;
  let frontVol = -1;
  for (const r of rows) {
    if (r.Contract !== contract) continue;
    if (String(r["ContractMonth(Week)"] ?? "").includes("/")) continue;
    if (r.TradingSession !== "一般") continue;
    const v = parseNum(r.Volume) ?? 0;
    if (v > frontVol) {
      frontVol = v;
      front = r;
    }
  }
  return front;
}

/** One BFI82U parser for 方法1籌碼 / 作戰室籌碼面： a leg with no
 *  parsed row is null (never 0), and 外資+投信 needs both rows. */
export function parseInstitutionalSplit(
  payload: { date?: string; data?: string[][] } | null,
): Pick<
  SharedChips,
  "date" | "foreignYi" | "trustYi" | "dealerYi" | "foreignTrustYi"
> {
  let foreign = 0;
  let trust = 0;
  let dealer = 0;
  let seenForeign = false;
  let seenTrust = false;
  let seenDealer = false;
  for (const r of payload?.data ?? []) {
    const name = r[0] ?? "";
    const net = parseNum(r[3]);
    if (net == null) continue;
    if (name.includes("外資")) {
      foreign += net;
      seenForeign = true;
    } else if (name.includes("投信")) {
      trust += net;
      seenTrust = true;
    } else if (name.includes("自營商")) {
      dealer += net;
      seenDealer = true;
    }
  }
  const raw = payload?.date ?? "";
  return {
    date:
      raw.length === 8
        ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
        : raw || null,
    foreignYi: seenForeign ? foreign / 1e8 : null,
    trustYi: seenTrust ? trust / 1e8 : null,
    dealerYi: seenDealer ? dealer / 1e8 : null,
    foreignTrustYi:
      seenForeign && seenTrust ? (foreign + trust) / 1e8 : null,
  };
}

export function parseMarginDelta(
  rows: Array<Record<string, string>> | null,
): number | null {
  if (!rows || rows.length === 0) return null;
  let deltaLots = 0;
  let seen = 0;
  for (const r of rows) {
    const todayBal = parseNum(r["融資今日餘額"]);
    const prevBal = parseNum(r["融資前日餘額"]);
    if (todayBal == null || prevBal == null) continue;
    deltaLots += todayBal - prevBal;
    seen++;
  }
  return seen > 0 ? deltaLots : null;
}

// ---------------------------------------------------------------------------
// Added comparison tracks （方法3／4／5） — three independent methods
// scored separately from the gp-style model above and from each other:
//
//   tech  （技術指標投票）: KD / RSI / MACD / MA5-MA20 / Bollinger each
//     cast one vote for the next session from the TAIEX close series
//     (FMTQIK carries closes only, so KD's RSV uses the 9-session
//     close range — disclosed on the page), PLUS three international
//     votes (added 2026-11-30 at the user's request): the US majors'
//     mean change (S&P 500 / Nasdaq / Dow), Nikkei 225 and KOSPI each
//     vote up above +0.3%, down below -0.3%, flat in between, using
//     the latest session of each market that precedes the target
//     TAIEX session. Probability = 50 + 5 pp per net vote over all
//     8 votes, clamped 5-95.
//   arima (ARIMAX 統計基準）: ARIMAX(p,1,q), p/q in 0..2, fitted on the
//     TAIEX close differences by iterative conditional least squares,
//     order picked by AIC, with two exogenous regressors known before
//     the target session opens: the US majors' mean change and the
//     KOSPI/Nikkei mean change of the latest sessions preceding it
//     (added 2026-11-30; falls back to plain ARIMA only when the
//     international source returns nothing). Next-day up-probability
//     = Phi(forecast / residual sigma) under a normal assumption —
//     disclosed.
//   lstm  (LSTM 深度學習）: an AI sequence forecast produced at lock
//     time by ctx.inference over the same inputs an LSTM would
//     consume (last 30 sessions of close / change / KD / RSI / MACD /
//     MA plus the latest institutional flow, margin change and TX
//     night session). This environment does not train neural-network
//     weights locally; the page states that plainly. No backtest is
//     fabricated for it — it accumulates locked records only.
//
// All three share the gp model's call rule (>=55% up, <=45% down,
// otherwise flat) and the ±0.3% flat band for grading. Locks are
// written by lockMethodPredictions (21:30 preliminary / 07:30 final,
// mirroring the gp model's schedule) into method_predictions and
// graded there once the target session's close exists in FMTQIK.
// ---------------------------------------------------------------------------

export type IndicatorSet = {
  k: number;
  d: number;
  rsi: number;
  dif: number;
  dea: number;
  hist: number;
  ma5: number;
  ma20: number;
  mid: number;
  pctB: number;
};

// The indicator factory (server/src/engine.ts) is the single
// implementation of every indicator on this site: the wrappers below
// keep the historical (number | null)[] shape for existing callers,
// and computeIndicatorSeries runs entirely on factory columns,
// cached per (series, indicator, params). The method-3 tech votes
// and the focus page therefore share one implementation with the
// strategy backtest engine — no second copy exists.
export const indicatorFactory = new IndicatorFactory();

function f64ToNullable(arr: Float64Array): Array<number | null> {
  return Array.from(arr, (v) => (Number.isFinite(v) ? v : null));
}

function seriesFingerprint(values: number[]): string {
  let sum = 0;
  let sumSq = 0;
  for (const v of values) {
    sum += v;
    sumSq += v * v;
  }
  return `n${values.length}|${values[0] ?? 0}|${values[values.length - 1] ?? 0}|${sum.toFixed(2)}|${sumSq.toFixed(2)}`;
}

export function smaArray(values: number[], period: number): Array<number | null> {
  return f64ToNullable(smaSeries(values, period));
}

type IndicatorSeries = {
  sets: Array<IndicatorSet | null>;
};

export function computeIndicatorSeries(closes: number[]): IndicatorSeries {
  const n = closes.length;
  const values = Float64Array.from(closes);
  const key = seriesFingerprint(closes);
  const ma5 = indicatorFactory.sma(key, values, 5);
  const ma20 = indicatorFactory.sma(key, values, 20);
  // KD from closes: RSV over the trailing 9 closes (FMTQIK has no
  // intraday high/low) — the factory's stochastic with highs = lows =
  // closes is exactly that approximation.
  const { k: kArr, d: dArr } = indicatorFactory.stoch(
    key,
    values,
    values,
    values,
    9,
    3,
    3,
  );
  // RSI(14), Wilder smoothing.
  const rsiArr = indicatorFactory.rsi(key, values, 14);
  // MACD: DIF = EMA12 - EMA26; DEA = EMA9 of DIF (SMA-seeded).
  const { dif: difArr, dea: deaArr, hist: histArr } = indicatorFactory.macd(
    key,
    values,
    12,
    26,
    9,
  );
  // Bollinger %B around the 20-session mean (population sd).
  const bb = indicatorFactory.bbands(key, values, 20, 2);

  const sets: Array<IndicatorSet | null> = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const k = kArr[i] ?? NaN;
    const d = dArr[i] ?? NaN;
    const rsi = rsiArr[i] ?? NaN;
    const dif = difArr[i] ?? NaN;
    const dea = deaArr[i] ?? NaN;
    const hist = histArr[i] ?? NaN;
    const m5 = ma5[i] ?? NaN;
    const m20 = ma20[i] ?? NaN;
    const pctB = bb.pctB[i] ?? NaN;
    if (
      !Number.isFinite(k) ||
      !Number.isFinite(d) ||
      !Number.isFinite(rsi) ||
      !Number.isFinite(dif) ||
      !Number.isFinite(dea) ||
      !Number.isFinite(hist) ||
      !Number.isFinite(m5) ||
      !Number.isFinite(m20) ||
      !Number.isFinite(pctB)
    ) {
      continue;
    }
    sets[i] = {
      k,
      d,
      rsi,
      dif,
      dea,
      hist,
      ma5: m5,
      ma20: m20,
      mid: m20,
      pctB,
    };
  }
  return { sets };
}

type TechVote = {
  name: string;
  value: string;
  signal: "up" | "down" | "flat";
};

export function fmtNum(n: number, digits = 1): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function techVotes(ind: IndicatorSet, p?: MethodParams): TechVote[] {
  const rsiUp = p?.rsiUp ?? 55;
  const rsiDown = p?.rsiDown ?? 45;
  const bbT = p?.bbThreshold ?? 0.5;
  const kd: TechVote["signal"] =
    ind.k > ind.d ? "up" : ind.k < ind.d ? "down" : "flat";
  const rsi: TechVote["signal"] =
    ind.rsi >= rsiUp ? "up" : ind.rsi <= rsiDown ? "down" : "flat";
  const macd: TechVote["signal"] =
    ind.hist > 0 ? "up" : ind.hist < 0 ? "down" : "flat";
  const ma: TechVote["signal"] =
    ind.ma5 > ind.ma20 ? "up" : ind.ma5 < ind.ma20 ? "down" : "flat";
  const bb: TechVote["signal"] =
    ind.pctB > bbT ? "up" : ind.pctB < bbT ? "down" : "flat";
  return [
    {
      name: "KD（9,3,3・收盤近似）",
      value: `K ${ind.k.toFixed(1)}／D ${ind.d.toFixed(1)}`,
      signal: kd,
    },
    {
      name: "RSI（14）",
      value: `RSI ${ind.rsi.toFixed(1)}（≥${rsiUp} 漲／≤${rsiDown} 跌）`,
      signal: rsi,
    },
    {
      name: "MACD（12,26,9）",
      value: `DIF ${fmtNum(ind.dif)}／DEA ${fmtNum(ind.dea)}／柱 ${ind.hist >= 0 ? "+" : "−"}${fmtNum(Math.abs(ind.hist))}`,
      signal: macd,
    },
    {
      name: "均線（MA5 vs MA20）",
      value: `MA5 ${fmtNum(ind.ma5)}／MA20 ${fmtNum(ind.ma20)}`,
      signal: ma,
    },
    {
      name: "布林通道（20, 2σ）",
      value: `%B ${ind.pctB.toFixed(2)}（中軌 ${fmtNum(ind.mid)}）`,
      signal: bb,
    },
  ];
}

export function techCallOf(
  votes: TechVote[],
  ppPerVote = 5,
): {
  probability: number;
  upVotes: number;
  downVotes: number;
  flatVotes: number;
} {
  const upVotes = votes.filter((v) => v.signal === "up").length;
  const downVotes = votes.filter((v) => v.signal === "down").length;
  const flatVotes = votes.length - upVotes - downVotes;
  const probability = clamp(50 + (upVotes - downVotes) * ppPerVote, 5, 95);
  return { probability, upVotes, downVotes, flatVotes };
}

// --- International votes + ARIMAX exogenous inputs ------------------------
//
// Shared alignment rule for both added tracks: for a target TAIEX
// session on date D, each foreign market contributes its latest
// completed session with date < D (US sessions close before the next
// Taipei morning; KOSPI/Nikkei open earlier than Taipei but their
// same-date session is not complete at lock time, so the preceding
// close is the honest input — the same pairing the correlation stats
// and method one's signals disclose). A change beyond ±0.3% (the
// shared flat band) votes / loads in that direction.

export const INTL_VOTE_BAND = 0.3;

function intlDayBefore(
  data: IntlIndexData,
  cutoff: string,
): IntlIndexDay | null {
  let best: IntlIndexDay | null = null;
  for (const d of data.days) {
    if (d.date < cutoff && (best == null || d.date > best.date)) best = d;
  }
  return best;
}

export function intlGroupMeanBefore(
  intl: IntlIndexData[],
  group: "us" | "asia",
  cutoff: string,
): { mean: number; parts: Array<{ def: IntlIndexDef; day: IntlIndexDay }> } | null {
  // Display-only indices (費城半導體) never enter a group mean:
  // this feeds the tech track's 美股大盤 vote and the ARIMAX
  // exogenous inputs, both defined on the three US majors.
  const parts = intl
    .filter((d) => d.def.group === group && !d.def.displayOnly)
    .map((d) => {
      const day = intlDayBefore(d, cutoff);
      return day ? { def: d.def, day } : null;
    })
    .filter((x): x is { def: IntlIndexDef; day: IntlIndexDay } => x != null);
  if (parts.length === 0) return null;
  return {
    mean: parts.reduce((s, x) => s + x.day.changePct, 0) / parts.length,
    parts,
  };
}

export function fmtSignedPct(v: number): string {
  return `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;
}

function intlSignalOf(
  changePct: number,
  band: number = INTL_VOTE_BAND,
): TechVote["signal"] {
  return changePct > band ? "up" : changePct < -band ? "down" : "flat";
}

// The three international votes for a target session. `asOf` is the
// latest completed TAIEX session date; a market whose freshest usable
// session is more than 6 calendar days before asOf votes flat with
// the staleness disclosed in its value (same guard as method one).
export function intlVotes(
  intl: IntlIndexData[],
  targetDate: string,
  asOf: string,
  band: number = INTL_VOTE_BAND,
): TechVote[] {
  if (intl.length === 0) {
    return [
      {
        name: "國際・美股大盤",
        value: "國際指數資料未取得，本票中性",
        signal: "flat",
      },
      {
        name: "國際・日經 225",
        value: "國際指數資料未取得，本票中性",
        signal: "flat",
      },
      {
        name: "國際・韓國 KOSPI",
        value: "國際指數資料未取得，本票中性",
        signal: "flat",
      },
    ];
  }
  const stale = (date: string) =>
    (new Date(`${asOf}T00:00:00Z`).getTime() -
      new Date(`${date}T00:00:00Z`).getTime()) /
      86400000 >
    6;
  const votes: TechVote[] = [];
  const us = intlGroupMeanBefore(intl, "us", targetDate);
  if (!us) {
    votes.push({
      name: "國際・美股大盤",
      value: "無目標日前的美股交易日，本票中性",
      signal: "flat",
    });
  } else {
    const freshest = us.parts.map((x) => x.day.date).sort().at(-1) ?? "";
    const isStale = freshest === "" || stale(freshest);
    votes.push({
      name: "國際・美股大盤（三大指數平均）",
      value:
        us.parts
          .map((x) => `${x.def.name} ${fmtSignedPct(x.day.changePct)}`)
          .join("／") +
        `，平均 ${fmtSignedPct(us.mean)}（${freshest} 收盤）` +
        (isStale ? "；資料已過時，本票中性" : ""),
      signal: isStale ? "flat" : intlSignalOf(us.mean, band),
    });
  }
  for (const key of ["nikkei", "kospi"] as const) {
    const label = key === "nikkei" ? "國際・日經 225" : "國際・韓國 KOSPI";
    const data = intl.find((d) => d.def.key === key);
    const day = data ? intlDayBefore(data, targetDate) : null;
    if (!data || !day) {
      votes.push({ name: label, value: "無目標日前的交易日，本票中性", signal: "flat" });
    } else if (stale(day.date)) {
      votes.push({
        name: label,
        value: `${fmtSignedPct(day.changePct)}（${day.date} 收盤）；資料已過時，本票中性`,
        signal: "flat",
      });
    } else {
      votes.push({
        name: label,
        value: `${fmtSignedPct(day.changePct)}（${day.date} 收盤）`,
        signal: intlSignalOf(day.changePct, band),
      });
    }
  }
  return votes;
}

// Exogenous inputs for ARIMAX, one entry per TAIEX session index:
// [US majors mean change, KOSPI/Nikkei mean change] of the latest
// foreign sessions preceding that session's date; null when either
// group has no usable session (the fit then starts after the gap).
export function buildExogByIndex(
  intl: IntlIndexData[],
  history: IndexDay[],
): Array<[number, number] | null> {
  return history.map((h) => {
    const us = intlGroupMeanBefore(intl, "us", h.date);
    const asia = intlGroupMeanBefore(intl, "asia", h.date);
    if (!us || !asia) return null;
    return [
      Math.round(us.mean * 100) / 100,
      Math.round(asia.mean * 100) / 100,
    ];
  });
}

// --- ARIMA / ARIMAX(p,1,q) on closes --------------------------------------

function solveLinear(aIn: number[][], bIn: number[]): number[] | null {
  const n = bIn.length;
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]?.[col] ?? 0) > Math.abs(a[pivot]?.[col] ?? 0)) {
        pivot = r;
      }
    }
    if (Math.abs(a[pivot]?.[col] ?? 0) < 1e-12) return null;
    if (pivot !== col) {
      const tmpRow = a[col];
      a[col] = a[pivot] ?? [];
      a[pivot] = tmpRow ?? [];
      const tmpB = b[col];
      b[col] = b[pivot] ?? 0;
      b[pivot] = tmpB ?? 0;
    }
    const pivVal = a[col]?.[col] ?? 0;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = (a[r]?.[col] ?? 0) / pivVal;
      if (factor === 0) continue;
      for (let c = col; c < n; c++) {
        const row = a[r];
        const prow = a[col];
        if (row && prow) row[c] = (row[c] ?? 0) - factor * (prow[c] ?? 0);
      }
      b[r] = (b[r] ?? 0) - factor * (b[col] ?? 0);
    }
  }
  const x: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    x[i] = (b[i] ?? 0) / (a[i]?.[i] ?? 1);
  }
  return x;
}

function ols(
  xRows: number[][],
  y: number[],
): { beta: number[]; residuals: number[]; sigma: number } | null {
  const k = xRows[0]?.length ?? 0;
  if (k === 0 || xRows.length <= k) return null;
  const xtx: number[][] = Array.from({ length: k }, () =>
    new Array(k).fill(0),
  );
  const xty: number[] = new Array(k).fill(0);
  xRows.forEach((row, ri) => {
    for (let i = 0; i < k; i++) {
      xty[i] = (xty[i] ?? 0) + (row[i] ?? 0) * (y[ri] ?? 0);
      for (let j = 0; j < k; j++) {
        const m = xtx[i];
        if (m) m[j] = (m[j] ?? 0) + (row[i] ?? 0) * (row[j] ?? 0);
      }
    }
  });
  const beta = solveLinear(xtx, xty);
  if (!beta) return null;
  const residuals = xRows.map((row, ri) => {
    let pred = 0;
    for (let i = 0; i < k; i++) pred += (row[i] ?? 0) * (beta[i] ?? 0);
    return (y[ri] ?? 0) - pred;
  });
  const sse = residuals.reduce((s, r) => s + r * r, 0);
  const sigma = Math.sqrt(sse / Math.max(1, residuals.length - k));
  return { beta, residuals, sigma };
}

type ArmaFit = {
  beta: number[];
  sigma: number;
  // Residual per diff index (0 where not estimable).
  residByIdx: number[];
  start: number;
};

function fitArma(
  diffs: number[],
  p: number,
  q: number,
  exogDiffs: Array<[number, number]> | null = null,
): ArmaFit | null {
  const n = diffs.length;
  const start = Math.max(p, q);
  if (n - start < 20) return null;
  let residByIdx: number[] = new Array(n).fill(0);
  let last: { beta: number[]; sigma: number } | null = null;
  for (let iter = 0; iter < 4; iter++) {
    const xRows: number[][] = [];
    const y: number[] = [];
    for (let t = start; t < n; t++) {
      const row: number[] = [1];
      // ARIMAX exogenous regressors sit right after the constant:
      // beta[1] = US mean change, beta[2] = Asia mean change.
      if (exogDiffs) {
        const ex = exogDiffs[t] ?? [0, 0];
        row.push(ex[0], ex[1]);
      }
      for (let i = 1; i <= p; i++) row.push(diffs[t - i] ?? 0);
      for (let j = 1; j <= q; j++) row.push(residByIdx[t - j] ?? 0);
      xRows.push(row);
      y.push(diffs[t] ?? 0);
    }
    const fit = ols(xRows, y);
    if (!fit) return null;
    const next: number[] = new Array(n).fill(0);
    fit.residuals.forEach((r, ri) => {
      next[start + ri] = r;
    });
    residByIdx = next;
    last = { beta: fit.beta, sigma: fit.sigma };
  }
  if (!last) return null;
  return { beta: last.beta, sigma: last.sigma, residByIdx, start };
}

type ArimaResult = {
  p: number;
  q: number;
  forecastDelta: number;
  sigma: number;
  forecastClose: number;
  forecastChangePct: number;
  sigmaPct: number;
  probability: number;
  // ARIMAX exogenous block; null when fitted as plain ARIMA (the
  // international source returned nothing for the fitting window).
  exog: {
    usMean: number;
    asiaMean: number;
    usBeta: number;
    asiaBeta: number;
  } | null;
};

function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  // Abramowitz & Stegun 7.1.26 erf approximation.
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t -
      0.284496736) *
      t +
      0.254829592) *
      t *
      Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

// ARIMAX fit. `exogBySession` (optional) is parallel to `closes`:
// entry i holds the exogenous values known before session i (see
// buildExogByIndex). The fit uses the trailing run of sessions whose
// exogenous values are all present (capped at 250 diffs, as before);
// `forecastExog` is the target session's exogenous pair. When either
// is missing the function degrades to the plain ARIMA fit.
export function fitArima(
  closes: number[],
  exogBySession?: Array<[number, number] | null>,
  forecastExog?: [number, number] | null,
  opts?: { maxP?: number; maxQ?: number; maxDiffs?: number },
): ArimaResult | null {
  const maxP = opts?.maxP ?? 2;
  const maxQ = opts?.maxQ ?? 2;
  const maxDiffs = opts?.maxDiffs ?? 250;
  if (closes.length < 40) return null;
  const lastClose = closes[closes.length - 1];
  if (lastClose == null || lastClose <= 0) return null;
  const allDiffs: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    allDiffs.push((closes[i] ?? 0) - (closes[i - 1] ?? 0));
  }
  // Trailing window: at most maxDiffs diffs, and (for ARIMAX) only
  // sessions whose exogenous inputs exist. diffs[k] is the change of
  // session (windowStart + k + 1) in the original closes indexing.
  let windowStart = Math.max(0, closes.length - 1 - maxDiffs);
  const useExog =
    exogBySession != null &&
    forecastExog != null &&
    exogBySession.length === closes.length;
  if (useExog && exogBySession) {
    let runStart = closes.length;
    for (let i = closes.length - 1; i >= 1; i--) {
      if (exogBySession[i] == null) break;
      runStart = i;
    }
    // Need the close before the first usable session for its diff.
    windowStart = Math.max(windowStart, runStart - 1);
  }
  const diffs = allDiffs.slice(windowStart);
  const exogDiffs: Array<[number, number]> | null =
    useExog && exogBySession
      ? diffs.map((_, k) => exogBySession[windowStart + k + 1] ?? [0, 0])
      : null;
  const n = diffs.length;
  const nEx = exogDiffs ? 2 : 0;
  let best: { p: number; q: number; fit: ArmaFit; aic: number } | null = null;
  for (let p = 0; p <= maxP; p++) {
    for (let q = 0; q <= maxQ; q++) {
      const fit = fitArma(diffs, p, q, exogDiffs);
      if (!fit || !(fit.sigma > 0)) continue;
      const nEff = n - fit.start;
      const aic =
        nEff * Math.log(fit.sigma * fit.sigma) + 2 * (p + q + 1 + nEx);
      if (!best || aic < best.aic) best = { p, q, fit, aic };
    }
  }
  if (!best) return null;
  const { p, q, fit } = best;
  let forecastDelta = fit.beta[0] ?? 0;
  let exog: ArimaResult["exog"] = null;
  if (exogDiffs && forecastExog) {
    const usBeta = fit.beta[1] ?? 0;
    const asiaBeta = fit.beta[2] ?? 0;
    forecastDelta += usBeta * forecastExog[0] + asiaBeta * forecastExog[1];
    exog = {
      usMean: forecastExog[0],
      asiaMean: forecastExog[1],
      usBeta: Math.round(usBeta * 100) / 100,
      asiaBeta: Math.round(asiaBeta * 100) / 100,
    };
  }
  for (let i = 1; i <= p; i++) {
    forecastDelta += (fit.beta[nEx + i] ?? 0) * (diffs[n - i] ?? 0);
  }
  for (let j = 1; j <= q; j++) {
    forecastDelta +=
      (fit.beta[nEx + p + j] ?? 0) * (fit.residByIdx[n - j] ?? 0);
  }
  const forecastClose = lastClose + forecastDelta;
  const forecastChangePct = (forecastDelta / lastClose) * 100;
  const sigmaPct = (fit.sigma / lastClose) * 100;
  const probability =
    sigmaPct > 0
      ? Math.round(clamp(normCdf(forecastChangePct / sigmaPct) * 100, 5, 95) * 10) / 10
      : 50;
  return {
    p,
    q,
    forecastDelta,
    sigma: fit.sigma,
    forecastClose: Math.round(forecastClose * 100) / 100,
    forecastChangePct: Math.round(forecastChangePct * 100) / 100,
    sigmaPct: Math.round(sigmaPct * 100) / 100,
    probability,
    exog,
  };
}

// --- Shared backtest scoring for the added tracks -------------------------

export const methodBacktestOut = z.object({
  days: z.number(),
  threeWayHits: z.number(),
  threeWayRate: z.number().nullable(),
  binaryHits: z.number(),
  binaryTotal: z.number(),
  binaryRate: z.number().nullable(),
  controlUpRate: z.number().nullable(),
  controlPrevRate: z.number().nullable(),
  last20: z.array(
    z.object({
      date: z.string(),
      outcome: z.enum(["right", "wrong", "unclear"]),
    }),
  ),
});

type MethodBacktest = z.infer<typeof methodBacktestOut>;

export function gradeOutcome(
  call: "up" | "down" | "flat",
  actualChangePct: number,
): "right" | "wrong" | "unclear" {
  const actual = outcomeClass(actualChangePct);
  if (call === actual) return "right";
  if (call === "flat" || actual === "flat") return "unclear";
  return "wrong";
}

/** Direction class under an explicit flat band — 方法6's band is a
 *  tunable parameter, so its calls, backtest and grading all read
 *  the band from the method's parameters instead of FLAT_BAND. */
export function bandClass(
  changePct: number,
  band: number,
): "up" | "down" | "flat" {
  if (changePct > band) return "up";
  if (changePct < -band) return "down";
  return "flat";
}

export function gradeOutcomeBand(
  call: "up" | "down" | "flat",
  actualChangePct: number,
  band: number,
): "right" | "wrong" | "unclear" {
  const actual = bandClass(actualChangePct, band);
  if (call === actual) return "right";
  if (call === "flat" || actual === "flat") return "unclear";
  return "wrong";
}

export function buildMethodBacktest(
  samples: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
    prevChangePct: number | null;
  }>,
  upThreshold = 55,
  downThreshold = 45,
): MethodBacktest {
  let threeHits = 0;
  let binHits = 0;
  let binTotal = 0;
  let upHits = 0;
  let prevHits = 0;
  let prevTotal = 0;
  const last20: MethodBacktest["last20"] = [];
  for (const s of samples) {
    const call = callOfP(s.probability, upThreshold, downThreshold);
    const actual = outcomeClass(s.actualChangePct);
    const outcome = gradeOutcome(call, s.actualChangePct);
    if (outcome === "right") threeHits += 1;
    if (call !== "flat") {
      binTotal += 1;
      if (
        (call === "up" && s.actualChangePct > 0) ||
        (call === "down" && s.actualChangePct < 0)
      ) {
        binHits += 1;
      }
    }
    if (actual === "up") upHits += 1;
    if (s.prevChangePct != null) {
      prevTotal += 1;
      if (outcomeClass(s.prevChangePct) === actual) prevHits += 1;
    }
    last20.push({ date: s.date, outcome });
  }
  const rate = (hits: number, total: number) =>
    total > 0 ? Math.round((hits / total) * 1000) / 10 : null;
  return {
    days: samples.length,
    threeWayHits: threeHits,
    threeWayRate: rate(threeHits, samples.length),
    binaryHits: binHits,
    binaryTotal: binTotal,
    binaryRate: rate(binHits, binTotal),
    controlUpRate: rate(upHits, samples.length),
    controlPrevRate: rate(prevHits, prevTotal),
    last20: last20.slice(-20),
  };
}

// --- 方法6・週期望值預測 (weekly expectation, added 2026-12-08) ----------
// The weekly track: for each trailing window (60 sessions ≈ 3
// months, 120 sessions ≈ 6 months by default — both lengths are
// tunable 方法6 parameters), average the TAIEX's weekly changes
// over the window and take that mean as the expected change for the
// NEXT week. The call uses the method's flat-band parameter
// (±0.3% by default: expected > band 偏漲， < −band 偏跌， otherwise
// 持平）. Locked after Friday's close (lockWeeklyPrediction), graded
// against the target week's actual change at the following weekly
// lock under the same band. The two windows are computed and scored
// separately; nothing here touches the seven daily methods.

type WeekBar = {
  // Friday of this week (YYYY-MM-DD); sessions group Mon–Fri.
  friday: string;
  // Last session actually present in this week.
  lastDate: string;
  // Index of that session in the history array.
  lastIndex: number;
  close: number;
  // Week-over-week change vs the previous week's close, %.
  changePct: number | null;
};

export function fridayOfWeek(iso: string): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  // Mon=1 … Fri=5, Sat=6, Sun=0 → shift forward to this week's Friday.
  const shift = (5 - date.getUTCDay() + 7) % 7;
  date.setUTCDate(date.getUTCDate() + shift);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function addDaysIso(iso: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function buildWeeks(history: IndexDay[]): WeekBar[] {
  const weeks: WeekBar[] = [];
  history.forEach((day, i) => {
    const friday = fridayOfWeek(day.date);
    const cur = weeks[weeks.length - 1];
    if (cur && cur.friday === friday) {
      cur.lastDate = day.date;
      cur.lastIndex = i;
      cur.close = day.close;
    } else {
      weeks.push({
        friday,
        lastDate: day.date,
        lastIndex: i,
        close: day.close,
        changePct: null,
      });
    }
  });
  for (let k = 1; k < weeks.length; k++) {
    const prev = weeks[k - 1];
    const cur = weeks[k];
    if (prev && cur && prev.close > 0) {
      cur.changePct =
        Math.round(((cur.close / prev.close) - 1) * 10000) / 100;
    }
  }
  return weeks;
}

/** Mean weekly change over the trailing `windowDays` sessions ending
 *  at session index `endIndex`: the week-end closes inside the
 *  window, differenced consecutively. Null when the window is not
 *  fully covered or yields fewer than 4 weekly changes. */
export function weeklyExpectation(
  weeks: WeekBar[],
  endIndex: number,
  windowDays: number,
): { expectedPct: number; weeksUsed: number } | null {
  const startIndex = endIndex - windowDays + 1;
  if (startIndex < 0) return null;
  const closes: number[] = [];
  for (const w of weeks) {
    if (w.lastIndex >= startIndex && w.lastIndex <= endIndex) {
      closes.push(w.close);
    }
  }
  if (closes.length < 5) return null;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < closes.length; i++) {
    const prev = closes[i - 1];
    const cur = closes[i];
    if (prev != null && cur != null && prev > 0) {
      sum += (cur / prev - 1) * 100;
      n += 1;
    }
  }
  if (n < 4) return null;
  return { expectedPct: Math.round((sum / n) * 100) / 100, weeksUsed: n };
}

export function buildWeeklyBacktest(
  samples: Array<{
    date: string;
    direction: "up" | "down" | "flat";
    actualChangePct: number;
    prevChangePct: number | null;
  }>,
  band: number = FLAT_BAND,
): MethodBacktest {
  let threeHits = 0;
  let binHits = 0;
  let binTotal = 0;
  let upHits = 0;
  let prevHits = 0;
  let prevTotal = 0;
  const last20: MethodBacktest["last20"] = [];
  for (const s of samples) {
    const actual = bandClass(s.actualChangePct, band);
    const outcome = gradeOutcomeBand(s.direction, s.actualChangePct, band);
    if (outcome === "right") threeHits += 1;
    if (s.direction !== "flat") {
      binTotal += 1;
      if (
        (s.direction === "up" && s.actualChangePct > 0) ||
        (s.direction === "down" && s.actualChangePct < 0)
      ) {
        binHits += 1;
      }
    }
    if (actual === "up") upHits += 1;
    if (s.prevChangePct != null) {
      prevTotal += 1;
      if (bandClass(s.prevChangePct, band) === actual) prevHits += 1;
    }
    last20.push({ date: s.date, outcome });
  }
  const rate = (hits: number, total: number) =>
    total > 0 ? Math.round((hits / total) * 1000) / 10 : null;
  return {
    days: samples.length,
    threeWayHits: threeHits,
    threeWayRate: rate(threeHits, samples.length),
    binaryHits: binHits,
    binaryTotal: binTotal,
    binaryRate: rate(binHits, binTotal),
    controlUpRate: rate(upHits, samples.length),
    controlPrevRate: rate(prevHits, prevTotal),
    last20: last20.slice(-20),
  };
}

export const weeklyWindowOut = z.object({
  windowDays: z.number(),
  label: z.string(),
  weeksUsed: z.number(),
  expectedPct: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  backtest: methodBacktestOut.nullable(),
});

export type WeeklyWindow = z.infer<typeof weeklyWindowOut>;

export type WeeklyComputation = {
  asOf: string | null;
  // Friday of the week after the latest session's week.
  targetWeekEnd: string | null;
  // The flat band the calls / backtest were computed under.
  flatBand: number;
  windows: WeeklyWindow[];
};

export function weeklyWindowLabel(windowDays: number): string {
  if (windowDays === 60) return "過去 3 個月";
  if (windowDays === 120) return "過去 6 個月";
  return `過去 ${windowDays} 個交易日`;
}

// --- 個股週期望值 (per-stock weekly expectation, added 2026-12-09) -------
// 方法6's rule applied to each of the watchlist stocks for the
// 觀察名單 / 持股 pages: the stock's OWN daily closes are grouped
// into Friday-close weeks (buildWeeks) and, per window,
// weeklyExpectation + bandClass under the method's own parameters
// produce its next-week call — identical logic to the TAIEX track
// above, but computed live, never locked and never graded, and it
// never touches weekly_predictions or the index track's locks and
// scoring. Closes come from a dedicated whole-market scan
// (fetchListedDay / fetchOtcDay, the same daily tables behind
// buildHistory) reaching ≈132 sessions back — one fetch per day
// covers every stock at once, where per-stock STOCK_DAY monthly
// reports needed 200+ requests and outlasted a page load. The scan
// keeps partial progress across calls under a per-call time budget
// (the factor pipeline's convergence pattern): an early call may
// cover only the short window, whose uncovered windows honestly
// report null （資料不足） under the same
// fewer-than-4-weekly-changes rule; once the scan completes, the
// result is cached like the other previews.

const stockWeeklyWindowOut = z.object({
  windowDays: z.number(),
  label: z.string(),
  weeksUsed: z.number(),
  expectedPct: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
});

export const stockWeeklyOut = z.object({
  symbol: z.string(),
  asOf: z.string().nullable(),
  windows: z.array(stockWeeklyWindowOut),
});

export const stockWeeklyResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  flatBand: z.number(),
  stocks: z.array(stockWeeklyOut),
});

export const stockWeeklyCache: { current: {
  key: string;
  at: number;
  value: z.infer<typeof stockWeeklyResponse>;
} | null } = { current: null };

export type StockDayCloses = { date: string; closes: Map<string, number> };

export const STOCK_WEEKLY_SESSIONS = 132;
export const stockWeeklyScan: { current: {
  key: string;
  /** Collected sessions, newest first as scanned. */
  days: StockDayCloses[];
  /** Next calendar day to try, stepping backwards. */
  nextCursor: string;
  scanned: number;
  done: boolean;
} | null } = { current: null };

// Per-stock weekly forecasts for the US watchlist block: 方法6's
// rule on each ticker's own Yahoo Finance daily closes (the same
// source as the US quotes — the chart API is asked for range=1y
// instead of 3mo so the 120-session window is covered; bars come
// from the shared bar-store, see fetchYearBars). The response
// reuses stockWeeklyOut so the
// client renders the Taiwan and US tables' 下週預測 columns with
// one component.

export const usWeeklyResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  flatBand: z.number(),
  stocks: z.array(stockWeeklyOut),
});

export const usWeeklyCache: { current: {
  key: string;
  at: number;
  value: z.infer<typeof usWeeklyResponse>;
} | null } = { current: null };

// --- Trial computation for tech + arima (cached like the gp preview) -----

// ---------------------------------------------------------------------------
// 方法7・HHT 週期預測 (Hilbert-Huang Transform, added 2026-12-08) —
// the index close series is decomposed by Empirical Mode
// Decomposition into Intrinsic Mode Functions (one per time scale)
// plus a monotone-ish residue (the long trend); each IMF then goes
// through the Hilbert transform (FFT-based analytic signal) for its
// instantaneous phase / frequency / amplitude. An IMF's current
// direction is its phase velocity direction at the last point
// (d/dt of a·cos φ ≈ −a·ω·sin φ, normalized by a·ω over the last
// few sessions), the residue contributes its 10-session slope, and
// the components are combined by variance (energy) share into one
// score in [−1, +1] that maps linearly to an up-probability. Calls
// and grading use the shared ±0.3% flat band, exactly like the other
// daily tracks. Everything is deterministic classical signal
// processing — no model inference involved.
// ---------------------------------------------------------------------------

/** Natural cubic spline second derivatives (Numerical Recipes). */
function splineSecondDerivs(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  const m2 = new Array<number>(n).fill(0);
  if (n < 3) return m2;
  const u = new Array<number>(n).fill(0);
  m2[0] = 0;
  u[0] = 0;
  for (let i = 1; i < n - 1; i++) {
    const x0 = xs[i - 1] ?? 0;
    const x1 = xs[i] ?? 0;
    const x2 = xs[i + 1] ?? 0;
    const sig = (x1 - x0) / (x2 - x0);
    const p = sig * (m2[i - 1] ?? 0) + 2;
    m2[i] = (sig - 1) / p;
    const dy2 = (ys[i + 1] ?? 0) - (ys[i] ?? 0);
    const dy1 = (ys[i] ?? 0) - (ys[i - 1] ?? 0);
    u[i] =
      (6 * (dy2 / (x2 - x1) - dy1 / (x1 - x0)) / (x2 - x0) -
        sig * (u[i - 1] ?? 0)) /
      p;
  }
  m2[n - 1] = 0;
  for (let i = n - 2; i >= 0; i--) {
    m2[i] = (m2[i] ?? 0) * (m2[i + 1] ?? 0) + (u[i] ?? 0);
  }
  return m2;
}

function splineEval(
  xs: number[],
  ys: number[],
  m2: number[],
  x: number,
): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (n === 1) return ys[0] ?? 0;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] ?? 0) <= x) lo = mid;
    else hi = mid;
  }
  const x0 = xs[lo] ?? 0;
  const x1 = xs[hi] ?? 0;
  const h = x1 - x0;
  if (h === 0) return ys[lo] ?? 0;
  const a = (x1 - x) / h;
  const b = (x - x0) / h;
  return (
    a * (ys[lo] ?? 0) +
    b * (ys[hi] ?? 0) +
    ((a * a * a - a) * (m2[lo] ?? 0) + (b * b * b - b) * (m2[hi] ?? 0)) *
      h *
      h / 6
  );
}

/** One EMD sifting pass set: extract a single IMF, or null when the
 *  input has too few extrema to form envelopes. */
function extractImf(input: number[]): number[] | null {
  const n = input.length;
  let h = input.slice();
  for (let iter = 0; iter < 12; iter++) {
    const maxIdx: number[] = [];
    const minIdx: number[] = [];
    for (let i = 1; i < n - 1; i++) {
      const v = h[i] ?? 0;
      if (v > (h[i - 1] ?? 0) && v >= (h[i + 1] ?? 0)) maxIdx.push(i);
      else if (v < (h[i - 1] ?? 0) && v <= (h[i + 1] ?? 0)) minIdx.push(i);
    }
    if (maxIdx.length < 2 || minIdx.length < 2) return null;
    const upX = [0, ...maxIdx, n - 1];
    const upY = upX.map((i) => h[i] ?? 0);
    const dnX = [0, ...minIdx, n - 1];
    const dnY = dnX.map((i) => h[i] ?? 0);
    const upM2 = splineSecondDerivs(upX, upY);
    const dnM2 = splineSecondDerivs(dnX, dnY);
    const prev = h;
    let num = 0;
    let den = 0;
    h = prev.map((v, i) => {
      const mean =
        (splineEval(upX, upY, upM2, i) + splineEval(dnX, dnY, dnM2, i)) / 2;
      const nv = v - mean;
      num += (v - nv) * (v - nv);
      den += v * v;
      return nv;
    });
    const sd = den > 0 ? num / den : 0;
    if (sd < 0.25) return h;
  }
  return h;
}

export function emdDecompose(
  values: number[],
  maxImfs: number,
): { imfs: number[][]; residue: number[] } {
  const imfs: number[][] = [];
  let residue = values.slice();
  for (let k = 0; k < maxImfs; k++) {
    const imf = extractImf(residue);
    if (!imf) break;
    imfs.push(imf);
    residue = residue.map((v, i) => v - (imf[i] ?? 0));
    // Stop when the residue has too few extrema to sift further.
    let extrema = 0;
    for (let i = 1; i < residue.length - 1; i++) {
      const v = residue[i] ?? 0;
      if (
        (v > (residue[i - 1] ?? 0) && v >= (residue[i + 1] ?? 0)) ||
        (v < (residue[i - 1] ?? 0) && v <= (residue[i + 1] ?? 0))
      ) {
        extrema += 1;
      }
    }
    if (extrema < 3) break;
  }
  return { imfs, residue };
}

/** Iterative radix-2 FFT in place (invert=false forward). */
function fftInPlace(re: number[], im: number[], invert: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = tr;
      const ti = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((invert ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j] ?? 0;
        const ui = im[i + j] ?? 0;
        const vr = re[i + j + len / 2] ?? 0;
        const vi = im[i + j + len / 2] ?? 0;
        const xr = vr * cwr - vi * cwi;
        const xi = vr * cwi + vi * cwr;
        re[i + j] = ur + xr;
        im[i + j] = ui + xi;
        re[i + j + len / 2] = ur - xr;
        im[i + j + len / 2] = ui - xi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  if (invert) {
    for (let i = 0; i < n; i++) {
      re[i] = (re[i] ?? 0) / n;
      im[i] = (im[i] ?? 0) / n;
    }
  }
}

/** Hilbert-transform analytic signal via FFT (zero-padded). */
function analyticSignal(x: number[]): { amp: number[]; phase: number[] } {
  const n = x.length;
  let size = 1;
  while (size < n) size <<= 1;
  const re = new Array<number>(size).fill(0);
  const im = new Array<number>(size).fill(0);
  for (let i = 0; i < n; i++) re[i] = x[i] ?? 0;
  fftInPlace(re, im, false);
  for (let k = 0; k < size; k++) {
    if (k === 0 || k === size / 2) continue;
    if (k < size / 2) {
      re[k] = (re[k] ?? 0) * 2;
      im[k] = (im[k] ?? 0) * 2;
    } else {
      re[k] = 0;
      im[k] = 0;
    }
  }
  fftInPlace(re, im, true);
  const amp = new Array<number>(n);
  const phase = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const r = re[i] ?? 0;
    const m = im[i] ?? 0;
    amp[i] = Math.hypot(r, m);
    phase[i] = Math.atan2(m, r);
  }
  return { amp, phase };
}

type HhtComponent = {
  name: string;
  periodDays: number | null;
  energyShare: number;
  contribution: number;
  signal: "up" | "down" | "flat";
};

type HhtResult = {
  probability: number;
  score: number;
  dominantPeriod: number | null;
  components: HhtComponent[];
};

export function hhtAnalyze(
  closes: number[],
  opts: { windowDays: number; maxImfs: number; probScale: number },
): HhtResult | null {
  const win = closes.slice(-opts.windowDays);
  const n = win.length;
  if (n < 60) return null;
  const { imfs, residue } = emdDecompose(win, opts.maxImfs);
  if (imfs.length === 0) return null;
  const variance = (arr: number[]): number => {
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    return arr.reduce((s, v) => s + (v - mean) * (v - mean), 0) / arr.length;
  };
  const parts: Array<{
    name: string;
    periodDays: number | null;
    variance: number;
    contribution: number;
  }> = [];
  let totalVar = 0;
  imfs.forEach((imf, idx) => {
    const { amp, phase } = analyticSignal(imf);
    // Mean instantaneous frequency over the last 20 sessions from
    // wrapped phase increments; period = 2π / ω̄.
    let omegaSum = 0;
    let omegaCount = 0;
    for (let t = Math.max(1, n - 20); t < n; t++) {
      let d = (phase[t] ?? 0) - (phase[t - 1] ?? 0);
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      if (d > 0.01) {
        omegaSum += d;
        omegaCount += 1;
      }
    }
    const omega = omegaCount > 0 ? omegaSum / omegaCount : 0;
    const periodDays = omega > 0.01 ? (2 * Math.PI) / omega : null;
    // Current direction: the IMF's own 3-session slope normalized by
    // its maximum possible slope a·ω — a phase-velocity reading in
    // [−1, +1] (≈ −sin φ at the last point).
    const aLast = amp[n - 1] ?? 0;
    const slope =
      ((imf[n - 1] ?? 0) - (imf[Math.max(0, n - 4)] ?? 0)) / 3;
    const maxSlope = aLast * Math.max(omega, 0.05);
    const contribution =
      maxSlope > 1e-9
        ? Math.max(-1, Math.min(1, slope / maxSlope))
        : 0;
    const v = variance(imf);
    totalVar += v;
    parts.push({
      name: `IMF${idx + 1}`,
      periodDays,
      variance: v,
      contribution,
    });
  });
  // The residue is the long trend: its 10-session relative move,
  // with a 1.5% move counting as a full-strength direction.
  const rLast = residue[n - 1] ?? 0;
  const rPrev = residue[Math.max(0, n - 11)] ?? rLast;
  const trendContribution =
    rLast !== 0
      ? Math.max(-1, Math.min(1, ((rLast - rPrev) / Math.abs(rLast)) * 100 / 1.5))
      : 0;
  const trendVar = variance(residue);
  totalVar += trendVar;
  parts.push({
    name: "長期趨勢",
    periodDays: null,
    variance: trendVar,
    contribution: trendContribution,
  });
  if (totalVar <= 0) return null;
  let score = 0;
  const components: HhtComponent[] = parts.map((pt) => {
    const share = pt.variance / totalVar;
    score += share * pt.contribution;
    return {
      name: pt.name,
      periodDays:
        pt.periodDays != null ? Math.round(pt.periodDays * 10) / 10 : null,
      energyShare: Math.round(share * 1000) / 10,
      contribution: Math.round(pt.contribution * 100) / 100,
      signal:
        pt.contribution > 0.15
          ? "up"
          : pt.contribution < -0.15
            ? "down"
            : "flat",
    };
  });
  const imfParts = parts.slice(0, -1);
  const dominant = imfParts.reduce<(typeof imfParts)[number] | null>(
    (best, pt) => (best == null || pt.variance > best.variance ? pt : best),
    null,
  );
  return {
    probability: Math.max(
      5,
      Math.min(95, Math.round((50 + score * opts.probScale) * 10) / 10),
    ),
    score: Math.round(score * 1000) / 1000,
    dominantPeriod:
      dominant?.periodDays != null
        ? Math.round(dominant.periodDays * 10) / 10
        : null,
    components,
  };
}

export const hhtTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  dominantPeriod: z.number().nullable(),
  imfCount: z.number(),
  score: z.number(),
  components: z.array(
    z.object({
      name: z.string(),
      periodDays: z.number().nullable(),
      energyShare: z.number(),
      contribution: z.number(),
      signal: z.enum(["up", "down", "flat"]),
    }),
  ),
});

export const bbandsTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  // Which band cross the latest close made: "down" = crossed below
  // the lower band (oversold → 偏漲 call), "up" = crossed above the
  // upper band (overbought → 偏跌 call), "none" = no cross （持平）.
  cross: z.enum(["down", "up", "none"]),
  close: z.number(),
  mid: z.number(),
  upper: z.number(),
  lower: z.number(),
  pctB: z.number(),
  period: z.number(),
  mult: z.number(),
});

/** 方法8・布林帶均值回歸 call from a close series: the SAME rule
 *  as the 模擬交易 bbands account (engine bbandsSeries, population
 *  SD; defaults 20 sessions, 2σ). A close crossing BELOW the lower
 *  band is read as oversold → expected rebound → up-probability
 *  above the up threshold; a close crossing ABOVE the upper band is
 *  overbought → expected pullback → below the down threshold; no
 *  cross is a flat 50% call. On a cross day the probability scales
 *  with how far beyond the band the close landed, in σ units
 *  (20pp base + 10pp per σ of overshoot, capped at ±30pp). Returns
 *  null when the series cannot fill the band window plus one prior
 *  close. */
export function bbandsCallFor(
  closes: number[],
  period: number,
  mult: number,
): {
  probability: number;
  cross: "down" | "up" | "none";
  close: number;
  mid: number;
  upper: number;
  lower: number;
  pctB: number;
} | null {
  const n = closes.length;
  if (n < period + 1) return null;
  const bb = bbandsSeries(closes, period, mult);
  const now = n - 1;
  const prev = n - 2;
  const nowClose = closes[now] ?? NaN;
  const prevClose = closes[prev] ?? NaN;
  const nowUpper = bb.upper[now] ?? NaN;
  const nowLower = bb.lower[now] ?? NaN;
  const nowMid = bb.mid[now] ?? NaN;
  const prevUpper = bb.upper[prev] ?? NaN;
  const prevLower = bb.lower[prev] ?? NaN;
  if (
    !Number.isFinite(nowClose) ||
    !Number.isFinite(prevClose) ||
    !Number.isFinite(nowUpper) ||
    !Number.isFinite(nowLower) ||
    !Number.isFinite(prevUpper) ||
    !Number.isFinite(prevLower)
  ) {
    return null;
  }
  const sd = (nowUpper - nowLower) / (2 * mult);
  let cross: "down" | "up" | "none" = "none";
  let probability = 50;
  if (prevClose >= prevLower && nowClose < nowLower) {
    cross = "down";
    const overshoot = sd > 0 ? (nowLower - nowClose) / sd : 0;
    probability = 50 + Math.min(30, 20 + overshoot * 10);
  } else if (prevClose <= prevUpper && nowClose > nowUpper) {
    cross = "up";
    const overshoot = sd > 0 ? (nowClose - nowUpper) / sd : 0;
    probability = 50 - Math.min(30, 20 + overshoot * 10);
  }
  return {
    probability: Math.round(probability * 10) / 10,
    cross,
    close: nowClose,
    mid: nowMid,
    upper: nowUpper,
    lower: nowLower,
    pctB: Math.round((bb.pctB[now] ?? 0) * 10000) / 10000,
  };
}

export const techTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  upVotes: z.number(),
  downVotes: z.number(),
  flatVotes: z.number(),
  votes: z.array(
    z.object({
      name: z.string(),
      value: z.string(),
      signal: z.enum(["up", "down", "flat"]),
    }),
  ),
});

export const arimaTrialOut = z.object({
  probability: z.number(),
  direction: z.enum(["up", "down", "flat"]),
  order: z.string(),
  forecastClose: z.number(),
  forecastChangePct: z.number(),
  sigmaPct: z.number(),
  // ARIMAX exogenous block for the target session; null when the fit
  // fell back to plain ARIMA (international source unavailable).
  exog: z
    .object({
      usMean: z.number(),
      asiaMean: z.number(),
      usBeta: z.number(),
      asiaBeta: z.number(),
    })
    .nullable(),
});

export type MethodTrials = {
  asOf: string | null;
  tech: z.infer<typeof techTrialOut> | null;
  arima: z.infer<typeof arimaTrialOut> | null;
  hht: z.infer<typeof hhtTrialOut> | null;
  bbands: z.infer<typeof bbandsTrialOut> | null;
  techBacktest: MethodBacktest | null;
  arimaBacktest: MethodBacktest | null;
  hhtBacktest: MethodBacktest | null;
  bbandsBacktest: MethodBacktest | null;
};

export const methodCache: { current: {
  asOf: string;
  at: number;
  key: string;
  value: MethodTrials;
} | null } = { current: null };

export const marketTableResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  tradeDate: z.string(),
  rows: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      open: z.number().nullable(),
      high: z.number().nullable(),
      low: z.number().nullable(),
      close: z.number(),
      change: z.number(),
      changePct: z.number(),
      volume: z.number(),
      value: z.number(),
    }),
  ),
});

// ---------------------------------------------------------------------------
// 方法2・口訣歷史回測 — the 8 mantras replayed over the longest TAIEX
// daily history the exchange publishes.
//
// Source: TWSE 發行量加權股價指數歷史資料 (the MI_5MINS_HIST monthly
// tables: per-session index open / high / low / close). The exchange
// serves these back to 1999-01-05 — its own stated floor ("查詢日期
// 小於88年1月5日") — so the backtest covers 1999-01 to the latest
// completed session (~28 years). Verified 2026-11-28: the 2026-11-27
// row (39,168.57 / 39,495.41 / 38,890.53 / 39,308.08) matches the MIS
// quote and the FMTQIK close exactly.
//
// Approximation (disclosed on the page): the live mantra checkpoints
// read intraday prices at 09:05 / 12:10 / 13:20, for which no public
// historical snapshots exist. The backtest therefore maps each
// checkpoint onto the daily OHLC: 09:05 -> the open, the afternoon
// session -> the close move, 13:20 -> the close, intraday surges /
// plunges -> the day's high / low. Thresholds are the system's own:
// big move = +/-1% vs the previous close, sideways band = +/-0.3%.
// Grading mirrors the live convention: a directional call is right
// when the graded move lands beyond the band in the called direction,
// wrong when it lands beyond the band the other way, unclear when it
// stays inside the band; a flat （橫盤/等待） call is right when the
// close stays inside the band and wrong when it leaves it (the
// 2026-11-27 live precedent for mantra 07). Each mantra's exact
// backtest rule travels with its result row and is printed on the
// page. Results are stored as a snapshot; the live mantra_stats
// records are never touched or summed with the backtest.
// ---------------------------------------------------------------------------

const MANTRA_TEXTS: Record<string, string> = {
  "01": "早上大跌就要買，早上大漲就要賣",
  "02": "下午大漲不追，下午大跌次日買",
  "03": "早上大跌不割，不漲不跌就睡覺",
  "04": "不沖高不賣，不跳水不買，橫盤不交易",
  "05": "買陰不買陽，賣陽不賣陰",
  "06": "逆勢而動，方為英雄",
  "07": "高低盤整，再等一等",
  "08": "高位橫盤再沖高，抓住時機趕緊拋",
};

/** The mantra backtest's approximation rules, worded with the
 *  method's CURRENT parameters （大漲／大跌門檻 bigMove、橫盤帶
 *  band) — the defaults (1% / ±0.3%) reproduce the original text. */
function mantraBacktestRules(
  bigMove: number,
  band: number,
): Record<string, string> {
  const bm = String(Math.round(bigMove * 100) / 100);
  const bd = String(Math.round(band * 100) / 100);
  return {
    "01": `開盤近似 09:05：開盤較昨收跌 ≥${bm}% 為買訊、漲 ≥${bm}% 為賣訊，以當日開盤→收盤的走勢驗證方向（逾 ±${bd}% 才算明確）。`,
    "02": `下午盤勢以當日收盤漲跌近似：收盤跌 ≥${bm}% 為次日買訊、漲 ≥${bm}% 為不追（看次日不漲），以次一交易日收盤漲跌驗證。`,
    "03": `開盤跌 ≥${bm}% 為不割（抱牢）：當日開盤後未再跌逾 ${bd}% 記對、再跌 ≥${bm}% 記錯、介於其間未判定；開盤在 ±${bd}% 內為睡覺（橫盤），以當日收盤是否仍在 ±${bd}% 內驗證。`,
    "04": `盤中以當日高低近似：最高較昨收漲 ≥${bm}% 為沖高賣訊，以收盤自高點回落 ≥${bd}% 記對、幾乎不回落（≤0.05%）記錯；最低跌 ≥${bm}% 為跳水買訊，以收盤自低點反彈幅度比照驗證；全日振幅 ≤0.6% 為橫盤不交易，以收盤是否在 ±${bd}% 內驗證。`,
    "05": "以當日 K 線陰陽為訊號（收盤近似 13:20）：陰線（收＜開）買、陽線（收＞開）賣，以次一交易日收盤漲跌驗證。",
    "06": `收盤漲 ≥${bm}% 逆勢賣、跌 ≥${bm}% 逆勢買，以次一交易日收盤漲跌驗證。`,
    "07": `開盤在 ±${bd}% 內且全日振幅 ≥0.5% 為高低盤整（等待），以當日收盤是否仍在 ±${bd}% 橫盤帶內驗證。`,
    "08": `昨收位於近 20 日收盤高位區（不低於最高收盤的 99%）、開盤在 ±${bd}% 內橫盤、且盤中最高再漲 ≥${bm}% 為沖高賣訊，以收盤自高點回落幅度驗證（同 04 沖高）。`,
  };
}

export type IndexOhlcDay = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
};

// Minimum share of requested months that must be present before a
// mantra backtest / parameter search may run on the series. Below
// this the sequence has real holes (TWSE rate limiting etc.) and
// computing on it would silently skew every hit rate, so callers
// refuse instead of storing / proposing from a partial history.
export const INDEX_HISTORY_MIN_MONTH_COVERAGE = 0.95;

type BtOutcome = "right" | "wrong" | "unclear";

function gradeDirectional(
  call: "up" | "down",
  actualPct: number,
  band: number = FLAT_BAND,
): BtOutcome {
  const cls = bandClass(actualPct, band);
  if (cls === "flat") return "unclear";
  return cls === call ? "right" : "wrong";
}

function gradeFlat(actualPct: number, band: number = FLAT_BAND): BtOutcome {
  return Math.abs(actualPct) <= band ? "right" : "wrong";
}

// Surge / plunge grading from the day's extreme: selling into a surge
// (or buying a plunge) is right when the close retraces at least the
// flat band from the extreme, wrong when the close essentially holds
// the extreme (within 0.05%), unclear in between.
function gradeFromExtreme(
  retracePct: number,
  band: number = FLAT_BAND,
): BtOutcome {
  if (retracePct >= band) return "right";
  if (retracePct <= 0.05) return "wrong";
  return "unclear";
}

export type MantraBacktestRow = {
  mantra: string;
  text: string;
  rule: string;
  appear: number;
  right: number;
  wrong: number;
  unclear: number;
  hitRate: number | null;
};

export function computeMantraBacktest(
  days: IndexOhlcDay[],
  bigMove = 1,
  band: number = FLAT_BAND,
): MantraBacktestRow[] {
  const acc = new Map<string, { right: number; wrong: number; unclear: number }>();
  for (const no of Object.keys(MANTRA_TEXTS)) {
    acc.set(no, { right: 0, wrong: 0, unclear: 0 });
  }
  const record = (no: string, outcome: BtOutcome) => {
    const entry = acc.get(no);
    if (entry) entry[outcome] += 1;
  };

  for (let i = 1; i < days.length; i++) {
    const d = days[i];
    const prev = days[i - 1];
    if (!d || !prev) continue;
    const pc = prev.close;
    if (pc <= 0 || d.open <= 0) continue;
    const openPct = ((d.open - pc) / pc) * 100;
    const closePct = ((d.close - pc) / pc) * 100;
    const highPct = ((d.high - pc) / pc) * 100;
    const lowPct = ((d.low - pc) / pc) * 100;
    const rangePct = ((d.high - d.low) / pc) * 100;
    const rocOpenClose = ((d.close - d.open) / d.open) * 100;
    const next = days[i + 1];
    const nextPct =
      next && d.close > 0 ? ((next.close - d.close) / d.close) * 100 : null;

    // 01 — morning big move (open approximates the 09:05 checkpoint).
    if (openPct <= -bigMove) record("01", gradeDirectional("up", rocOpenClose, band));
    else if (openPct >= bigMove) record("01", gradeDirectional("down", rocOpenClose, band));

    // 02 — afternoon big drop -> buy next day; afternoon big rise ->
    // do not chase (graded as a next-day not-up call).
    if (nextPct != null) {
      if (closePct <= -bigMove) record("02", gradeDirectional("up", nextPct, band));
      else if (closePct >= bigMove) record("02", gradeDirectional("down", nextPct, band));
    }

    // 03 — morning big drop -> do not cut; flat open -> sleep (flat).
    if (openPct <= -bigMove) {
      record(
        "03",
        rocOpenClose > -band
          ? "right"
          : rocOpenClose <= -bigMove
            ? "wrong"
            : "unclear",
      );
    } else if (Math.abs(openPct) <= band) {
      record("03", gradeFlat(closePct, band));
    }

    // 04 — surge then sell / plunge then buy / narrow range no trade.
    if (highPct >= bigMove) {
      record("04", gradeFromExtreme(((d.high - d.close) / d.high) * 100, band));
    } else if (lowPct <= -bigMove) {
      record("04", gradeFromExtreme(((d.close - d.low) / d.low) * 100, band));
    } else if (rangePct <= 0.6) {
      record("04", gradeFlat(closePct, band));
    }

    // 05 — buy a yin candle, sell a yang candle (next-day grading).
    if (nextPct != null) {
      if (d.close < d.open) record("05", gradeDirectional("up", nextPct, band));
      else if (d.close > d.open) record("05", gradeDirectional("down", nextPct, band));
    }

    // 06 — contrarian on a big close (next-day grading).
    if (nextPct != null) {
      if (closePct >= bigMove) record("06", gradeDirectional("down", nextPct, band));
      else if (closePct <= -bigMove) record("06", gradeDirectional("up", nextPct, band));
    }

    // 07 — flat open with a real intraday range = consolidation, wait.
    if (Math.abs(openPct) <= band && rangePct >= 0.5) {
      record("07", gradeFlat(closePct, band));
    }

    // 08 — sideways at a 20-session high, then another surge: sell.
    if (i >= 20 && Math.abs(openPct) <= band && highPct >= bigMove) {
      let maxClose20 = 0;
      for (let j = i - 20; j < i; j++) {
        const c = days[j]?.close ?? 0;
        if (c > maxClose20) maxClose20 = c;
      }
      if (maxClose20 > 0 && pc >= 0.99 * maxClose20) {
        record("08", gradeFromExtreme(((d.high - d.close) / d.high) * 100, band));
      }
    }
  }

  const rules = mantraBacktestRules(bigMove, band);
  return Object.keys(MANTRA_TEXTS)
    .sort()
    .map((no) => {
      const entry = acc.get(no) ?? { right: 0, wrong: 0, unclear: 0 };
      const judged = entry.right + entry.wrong;
      return {
        mantra: no,
        text: MANTRA_TEXTS[no] ?? "",
        rule: rules[no] ?? "",
        appear: entry.right + entry.wrong + entry.unclear,
        right: entry.right,
        wrong: entry.wrong,
        unclear: entry.unclear,
        hitRate:
          judged > 0 ? Math.round((entry.right / judged) * 1000) / 10 : null,
      };
    });
}

// ---------------------------------------------------------------------------
// US content for the 排行 / 板塊 / 因子 pages (added 2026-12-10, user:
// 「排行、板塊、行事曆三頁也加入美股成份」) — the 14 US watchlist
// tickers, the S&P 500 benchmark and 11 GICS sector ETFs, all fed by
// the SAME TWSE-first routed daily bars as the signal lights and
// the 方法6 US weekly expectations (fetchUsYearBars), through the
// shared bar-store cache (INTL_CACHE_MS). Computed live, nothing
// stored; the tickers and ETFs stay display-only — they never enter
// the Taiwan watchlist, the mantra ledger, the sim accounts, the
// focus picker or any strategy scope. Boards that need data the US
// market does not publish for this site （法人買賣超 / 融資） are not
// computed at all; the pages say so.
// ---------------------------------------------------------------------------

export const US_SPX_KEY = "^GSPC";

/** 方法6・週期望值 windows for one US ticker from bars already in
 *  hand — the identical computation getUsWeeklyExpectations runs
 *  (same windows, same flat band, same fewer-than-4-weekly-changes
 *  資料不足 rule), so the figure agrees everywhere it appears.
 *  Completed sessions only (completedUsBars, the signal lights'
 *  rule): an intraday bar for today (before 16:00 ET) is dropped
 *  here so every caller — boards, sectors, usWeeklyData — gets
 *  the same completed-session figure and asOf. */
export function usWeeklyFor(
  symbol: string,
  bars: UsYearBar[],
  wp: MethodParams,
): z.infer<typeof stockWeeklyOut> {
  const band = wp.flatBand ?? FLAT_BAND;
  const windowDaysList = [
    ...new Set([wp.windowA ?? 60, wp.windowB ?? 120]),
  ].sort((a, b) => a - b);
  const { bars: usable } = completedUsBars(bars);
  const days: IndexDay[] = usable.map((b) => ({
    date: b.date,
    close: b.close,
    changePct: 0,
    valueYi: null,
  }));
  const asOf = days.length > 0 ? (days[days.length - 1]?.date ?? null) : null;
  const weeks = buildWeeks(days);
  const lastIndex = days.length - 1;
  const windows = windowDaysList.map((windowDays) => {
    const exp =
      lastIndex >= 0 ? weeklyExpectation(weeks, lastIndex, windowDays) : null;
    return {
      windowDays,
      label: weeklyWindowLabel(windowDays),
      weeksUsed: exp?.weeksUsed ?? 0,
      expectedPct: exp?.expectedPct ?? null,
      direction: exp ? bandClass(exp.expectedPct, band) : null,
    };
  });
  return { symbol, asOf, windows };
}
