import {
  type Ctx,
  z,
} from "./runtime";
import {
  INDEX_HISTORY_MIN_MONTH_COVERAGE,
  arimaTrialOut,
  bbandsTrialOut,
  computeIndicatorSeries,
  computeMantraBacktest,
  hhtTrialOut,
  methodBacktestOut,
  techTrialOut,
  type MantraBacktestRow,
  weeklyWindowOut,
} from "./shared-prediction-engine";
import * as schema from "./schema";
import {
  and,
  desc,
  eq,
  isNull,
} from "drizzle-orm";
import {
  FLAT_BAND,
  clamp,
  loadMethodParams,
  type IndexDay,
} from "./shared-model-params";
import { chipsSnapshotOf, loadSharedMarketSnapshot } from "./market-market-snapshot";
import { fetchIndexOhlcHistory } from "./market-weekly-outlook";

export const weeklyLockOut = z.object({
  id: z.number(),
  targetWeekEnd: z.string(),
  windowDays: z.number(),
  expectedPct: z.number(),
  direction: z.string(),
  basis: z.string(),
  // Lock-time flat-band snapshot (percent); null on rows locked
  // before the snapshot existed (graded under the then-current
  // band, marked in basis).
  flatBand: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
});

export const weeklyExpectationResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  targetWeekEnd: z.string().nullable(),
  flatBand: z.number(),
  windows: z.array(weeklyWindowOut),
  locks: z.array(weeklyLockOut),
});

export const lockWeeklyResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  targetWeekEnd: z.string(),
  graded: z.number(),
  lockedWindows: z.array(z.number()),
});

// --- Lock-time input snapshots （鎖定輸入快照， added 2026-12-08) --------
//
// Every lock (lockPrediction / lockMethodPredictions /
// lockWeeklyPrediction, and recordDay for the mantra track) stores
// the COMPLETE inputs behind its call in prediction_snapshots, next
// to the locked result, so a lock can later be replayed honestly —
// the optimizer's replays and any long-horizon AI prediction read
// these rows instead of the one-line basis summaries. Payload
// shapes (one JSON document per method, `version: 1`):
//   gp:     { params, signals: [{name, value, adjustment, note}],
//             indexSeries: [{date, close, changePct}] }
//   mantra: { day: {prevClose, open, high, low, close,
//             changePoints, changePct}, matched, mantraOutcomes }
//   tech:   { params, votes: [{name, value, signal}],
//             indicators: {k, d, rsi, dif, dea, hist, ma5, ma20,
//             pctB}, indexSeries }
//   arima:  { params, order, forecastClose, forecastChangePct,
//             sigmaPct, exog, indexSeries }
//   lstm:   { params: {windowDays}, series: [LstmSeriesRow],
//             foreignTrustYi, marginDeltaLots, nightPct, intl,
//             rationale }
//   weekly: { params, windowDays, weeksUsed, expectedPct,
//             weeklySeries: [{friday, lastDate, close, changePct}] }
//   hht:    { params, score, dominantPeriod, components,
//             windowSeries: [{date, close}], imfs: number[][],
//             residue: number[] }
// Snapshots are upserted per (method, targetDate, kind, windowDays)
// exactly like the lock rows they accompany: a re-lock replaces the
// snapshot with the inputs that actually produced the new lock.
// Locks from before this feature have NO snapshot row — the page
// says so; nothing is backfilled.

type SnapshotMethod =
  | "gp"
  | "mantra"
  | "tech"
  | "arima"
  | "lstm"
  | "hht"
  | "weekly"
  | "bbands";

export async function savePredictionSnapshot(
  ctx: Ctx,
  snap: {
    method: SnapshotMethod;
    targetDate: string;
    kind: string;
    windowDays?: number | null;
    asOf: string;
    probability?: number | null;
    direction?: string;
    payload: Record<string, unknown>;
    // Mantra only: the account generation the snapshot belongs to.
    // Every other method leaves it null.
    era?: number | null;
  },
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const era = snap.method === "mantra" ? (snap.era ?? null) : null;
  // window_days is part of the (method, target_date, kind,
  // window_days) unique index (migration 0027); SQLite treats NULLs
  // as distinct in a unique index, so "no window" is stored as the
  // -1 sentinel (the migration rewrote the historical NULLs the
  // same way) and the read actions map -1 back to null.
  const values = {
    method: snap.method,
    targetDate: snap.targetDate,
    kind: snap.kind,
    windowDays: snap.windowDays ?? -1,
    asOf: snap.asOf,
    probability: snap.probability ?? null,
    direction: snap.direction ?? "",
    era,
    payload: JSON.stringify({ version: 1, ...snap.payload }),
    updatedAt: now,
  };
  const sameKey = await db
    .select()
    .from(schema.predictionSnapshots)
    .where(
      and(
        eq(schema.predictionSnapshots.method, snap.method),
        eq(schema.predictionSnapshots.targetDate, snap.targetDate),
        eq(schema.predictionSnapshots.kind, snap.kind),
        eq(schema.predictionSnapshots.windowDays, values.windowDays),
        // Mantra snapshots dedupe per era as well, so locks from
        // two different eras for the same date never overwrite
        // each other.
        snap.method === "mantra"
          ? era == null
            ? isNull(schema.predictionSnapshots.era)
            : eq(schema.predictionSnapshots.era, era)
          : undefined,
      ),
    )
    .limit(1);
  const existing = sameKey[0];
  if (existing) {
    // Re-lock replaces the snapshot (full-column update by id).
    await db
      .update(schema.predictionSnapshots)
      .set(values)
      .where(eq(schema.predictionSnapshots.id, existing.id));
  } else {
    // onConflictDoNothing is the race backstop: if a row for the
    // unique key appeared since the select (for mantra, one owned
    // by another era), it is left untouched rather than overwritten.
    await db
      .insert(schema.predictionSnapshots)
      .values(values)
      .onConflictDoNothing();
  }
}

/** The index close series as fetched at lock time (the exact series
 *  the daily methods read), rounded for storage. */
export function snapshotIndexSeries(
  history: IndexDay[],
  maxSessions?: number,
): Array<{ date: string; close: number; changePct: number }> {
  const rows = maxSessions ? history.slice(-maxSessions) : history;
  return rows.map((h) => ({
    date: h.date,
    close: h.close,
    changePct: Math.round(h.changePct * 100) / 100,
  }));
}

const snapshotSummaryOut = z.object({
  id: z.number(),
  method: z.string(),
  targetDate: z.string(),
  kind: z.string(),
  windowDays: z.number().nullable(),
  asOf: z.string(),
  probability: z.number().nullable(),
  direction: z.string(),
  // Byte size of the stored payload — the list view's size hint.
  payloadBytes: z.number(),
  createdAt: z.string(),
});

export const predictionSnapshotsResponse = z.object({
  ok: z.boolean(),
  snapshots: z.array(snapshotSummaryOut),
});

export const predictionSnapshotDetailResponse = z.object({
  ok: z.boolean(),
  snapshot: z
    .object({
      id: z.number(),
      method: z.string(),
      targetDate: z.string(),
      kind: z.string(),
      windowDays: z.number().nullable(),
      asOf: z.string(),
      probability: z.number().nullable(),
      direction: z.string(),
      payload: z.string(),
      createdAt: z.string(),
    })
    .nullable(),
});

// --- LSTM (AI sequence forecast, produced at lock time) -------------------

const lstmInferenceSchema = z.object({
  probability: z.number().min(0).max(100),
  rationale: z.string().max(1000),
});

type LstmSeriesRow = {
  date: string;
  close: number;
  changePct: number;
  k: number | null;
  d: number | null;
  rsi: number | null;
  macdHist: number | null;
  ma5: number | null;
  ma20: number | null;
};

export async function computeLstmForecast(
  ctx: Ctx,
  history: IndexDay[],
  windowDays = 30,
): Promise<{
  probability: number;
  rationale: string;
  detail: string;
  // The exact inputs behind the AI call, in structured form — the
  // lock-time snapshot （方法5） stores these verbatim so the lock
  // can be replayed later; the prompt text below is built from the
  // same values.
  seriesRows: LstmSeriesRow[];
  chips: {
    foreignTrustYi: number | null;
    marginDeltaLots: number | null;
    nightPct: number | null;
    intl: Record<string, number>;
  };
} | null> {
  if (history.length < 40) return null;
  const closes = history.map((h) => h.close);
  const series = computeIndicatorSeries(closes);
  const lines: string[] = [
    "日期 收盤 漲跌% K D RSI MACD柱 MA5 MA20",
  ];
  const seriesRows: LstmSeriesRow[] = [];
  const from = Math.max(0, history.length - windowDays);
  for (let i = from; i < history.length; i++) {
    const day = history[i];
    if (!day) continue;
    const set = series.sets[i];
    const r2 = (v: number | null | undefined) =>
      v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
    seriesRows.push({
      date: day.date,
      close: day.close,
      changePct: day.changePct,
      k: r2(set?.k),
      d: r2(set?.d),
      rsi: r2(set?.rsi),
      macdHist: r2(set?.hist),
      ma5: r2(set?.ma5),
      ma20: r2(set?.ma20),
    });
    const f = (v: number | null | undefined) =>
      v == null ? "—" : v.toFixed(1);
    lines.push(
      `${day.date} ${day.close.toFixed(2)} ${day.changePct >= 0 ? "+" : ""}${day.changePct.toFixed(2)} ${f(set?.k)} ${f(set?.d)} ${f(set?.rsi)} ${f(set?.hist)} ${f(set?.ma5)} ${f(set?.ma20)}`,
    );
  }

  // Latest chips context (same public sources as the gp preview,
  // via the shared fetchChipsSnapshot). The snapshot is unrounded;
  // the rounding below is this caller's display layer, exactly as
  // before: 法人 0.1 億元、融資 whole lots、夜盤 2 decimals. A null
  // leg stays null and the prompt says 未取得.
  const market = await loadSharedMarketSnapshot();
  const chips = chipsSnapshotOf(market);
  const foreignTrustYi =
    chips.foreignTrustYi == null
      ? null
      : Math.round(chips.foreignTrustYi * 10) / 10;
  const marginDeltaLots =
    chips.marginDeltaLots == null ? null : Math.round(chips.marginDeltaLots);
  const nightPct =
    chips.nightPct == null ? null : Math.round(chips.nightPct * 100) / 100;

  // International context: US majors overnight + KOSPI/Nikkei
  // latest session changes (same Yahoo Finance source as the gp
  // model's international signals).
  let intlText = "未取得";
  let intlDetail: Record<string, number> = {};
  try {
    const intl = market.intl;
    const parts: string[] = [];
    for (const d of intl) {
      // Display-only indices (費城半導體) stay out of the LSTM
      // prompt context too — card display only, per the user.
      if (d.def.displayOnly) continue;
      const day = d.days[d.days.length - 1];
      if (!day) continue;
      parts.push(
        `${d.def.name} ${day.changePct >= 0 ? "+" : ""}${day.changePct.toFixed(2)}%（${day.date}）`,
      );
      intlDetail[d.def.key] = day.changePct;
    }
    if (parts.length > 0) intlText = parts.join("、");
  } catch {
    intlText = "未取得";
    intlDetail = {};
  }

  const chipsText = [
    `法人（外資＋投信）最新買賣超：${foreignTrustYi != null ? `${foreignTrustYi >= 0 ? "買超" : "賣超"} ${Math.abs(foreignTrustYi)} 億元` : "未取得"}`,
    `融資餘額最新變化：${marginDeltaLots != null ? `${marginDeltaLots >= 0 ? "增加" : "減少"} ${Math.abs(marginDeltaLots).toLocaleString("en-US")} 張` : "未取得"}`,
    `台指期夜盤最新漲跌（對前一交易日日盤結算）：${nightPct != null ? `${nightPct >= 0 ? "+" : ""}${nightPct}%` : "未取得"}`,
    `國際指數最新漲跌（美股為隔夜收盤；日韓比台股早開盤，定案鎖定時為前一交易日收盤）：${intlText}`,
  ].join("\n");

  const prompt = `你是一個以 LSTM 類序列學習架構運作的台股指數預測模型，輸入是加權股價指數的歷史序列與籌碼面資訊。請只根據下列數據，估計下一個交易日加權指數上漲的機率（0 到 100），並用一到兩句繁體中文說明主要依據（趨勢、動能、超買超賣、籌碼方向等）。不要提及你是語言模型，不要給投資建議，不要輸出數據以外的內容。

最近 ${windowDays} 個交易日序列：
${lines.join("\n")}

籌碼面（最新完成交易日）：
${chipsText}`;

  let result: { probability: number; rationale: string };
  try {
    result = await ctx.inference.complete(prompt, {
      schema: lstmInferenceSchema,
      timeout_secs: 30,
    });
  } catch {
    // AI unavailable / timed out / schema mismatch: no LSTM
    // forecast this run (caller already handles null).
    return null;
  }
  const probability = Math.round(clamp(result.probability, 5, 95) * 10) / 10;
  return {
    probability,
    rationale: result.rationale.trim(),
    detail: JSON.stringify({
      asOf: history[history.length - 1]?.date ?? "",
      sessions: history.length - from,
      foreignTrustYi,
      marginDeltaLots,
      nightPct,
      intl: intlDetail,
    }),
    seriesRows,
    chips: { foreignTrustYi, marginDeltaLots, nightPct, intl: intlDetail },
  };
}


export const methodLockOut = z.object({
  id: z.number(),
  date: z.string(),
  method: z.enum(["tech", "arima", "lstm", "hht", "bbands"]),
  kind: z.enum(["preliminary", "final"]),
  probability: z.number().nullable(),
  direction: z.string(),
  basis: z.string(),
  detail: z.string(),
  actualClose: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
  // Data-quality flag ("stale_input" for the 2026-12-01 preliminary
  // tech/arima rows locked from a truncated series); flagged rows
  // are records only — never graded, never counted in tallies.
  dataQuality: z.string().nullable(),
});

export const methodForecastsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  tech: techTrialOut.nullable(),
  arima: arimaTrialOut.nullable(),
  hht: hhtTrialOut.nullable(),
  bbands: bbandsTrialOut.nullable(),
  lstm: z
    .object({
      probability: z.number().nullable(),
      direction: z.string(),
      basis: z.string(),
      targetDate: z.string(),
      kind: z.enum(["preliminary", "final"]),
    })
    .nullable(),
  techBacktest: methodBacktestOut.nullable(),
  arimaBacktest: methodBacktestOut.nullable(),
  hhtBacktest: methodBacktestOut.nullable(),
  bbandsBacktest: methodBacktestOut.nullable(),
  locks: z.array(methodLockOut),
});

export const lockMethodsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  targetDate: z.string(),
  graded: z.number(),
  lockedMethods: z.array(z.string()),
});

export const flagStaleResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  flagged: z.number(),
});

const mantraBacktestRowOut = z.object({
  mantra: z.string(),
  text: z.string(),
  rule: z.string(),
  appear: z.number(),
  right: z.number(),
  wrong: z.number(),
  unclear: z.number(),
  hitRate: z.number().nullable(),
});

export const mantraBacktestResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  snapshot: z
    .object({
      fromDate: z.string(),
      toDate: z.string(),
      sessions: z.number(),
      monthsLoaded: z.number(),
      monthsRequested: z.number(),
      computedAt: z.string(),
      // The 方法2 parameters this snapshot was computed with;
      // null for snapshots stored before parameters existed.
      paramsUsed: z
        .object({ bigMove: z.number(), flatBand: z.number() })
        .nullable(),
      rows: z.array(mantraBacktestRowOut),
    })
    .nullable(),
});

export const refreshMantraBacktestResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  fromDate: z.string().nullable(),
  toDate: z.string().nullable(),
  sessions: z.number(),
});

type MantraBacktestPayload = {
  monthsLoaded: number;
  monthsRequested: number;
  paramsUsed?: { bigMove: number; flatBand: number };
  rows: MantraBacktestRow[];
};

export async function loadMantraBacktest(
  ctx: Ctx,
): Promise<z.infer<typeof mantraBacktestResponse>> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.mantraBacktestSnapshots)
    .orderBy(desc(schema.mantraBacktestSnapshots.id))
    .limit(1);
  const row = rows[0];
  if (!row) {
    return { ok: true, message: "尚無回測結果，等待首次計算。", snapshot: null };
  }
  try {
    const payload = JSON.parse(row.payload) as MantraBacktestPayload;
    return {
      ok: true,
      message: "",
      snapshot: {
        fromDate: row.fromDate,
        toDate: row.toDate,
        sessions: row.sessions,
        monthsLoaded: payload.monthsLoaded,
        monthsRequested: payload.monthsRequested,
        computedAt: row.fetchedAt.toISOString(),
        paramsUsed: payload.paramsUsed ?? null,
        rows: payload.rows,
      },
    };
  } catch {
    return { ok: false, message: "回測結果讀取失敗，請重新計算。", snapshot: null };
  }
}

export async function computeAndStoreMantraBacktest(
  ctx: Ctx,
): Promise<z.infer<typeof refreshMantraBacktestResponse>> {
  const { days, monthsLoaded, monthsRequested } =
    await fetchIndexOhlcHistory(ctx);
  if (
    monthsRequested > 0 &&
    monthsLoaded / monthsRequested < INDEX_HISTORY_MIN_MONTH_COVERAGE
  ) {
    return {
      ok: false,
      message: `歷史資料不足：月份資料僅 ${monthsLoaded}/${monthsRequested}（${Math.round((monthsLoaded / monthsRequested) * 1000) / 10}%，低於 ${INDEX_HISTORY_MIN_MONTH_COVERAGE * 100}% 門檻），未用殘缺序列計算、未寫入回測快照，請稍後再試。`,
      fromDate: null,
      toDate: null,
      sessions: days.length,
    };
  }
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last || days.length < 100) {
    return {
      ok: false,
      message: `歷史資料取得不足（僅 ${days.length} 個交易日），未寫入回測結果，請稍後再試。`,
      fromDate: null,
      toDate: null,
      sessions: days.length,
    };
  }
  const allParams = await loadMethodParams(ctx);
  const mantraP = allParams.mantra;
  const bigMove = mantraP.bigMove ?? 1;
  const band = mantraP.flatBand ?? FLAT_BAND;
  const rows = computeMantraBacktest(days, bigMove, band);
  const payload: MantraBacktestPayload = {
    monthsLoaded,
    monthsRequested,
    paramsUsed: { bigMove, flatBand: band },
    rows,
  };
  const db = ctx.db<typeof schema>();
  await db.insert(schema.mantraBacktestSnapshots).values({
    fromDate: first.date,
    toDate: last.date,
    sessions: days.length,
    payload: JSON.stringify(payload),
  });
  return {
    ok: true,
    message: `回測完成：${first.date} 至 ${last.date}，共 ${days.length} 個交易日（月份資料 ${monthsLoaded}/${monthsRequested}）。`,
    fromDate: first.date,
    toDate: last.date,
    sessions: days.length,
  };
}
