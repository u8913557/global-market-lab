import {
  type Ctx,
  z,
} from "./runtime";
import { CHANNEL_TARGET_BULLISH } from "./shared/constants";
import {
  type WarDimension,
  type WarSignal,
  warDimension,
  warDimensionOut,
  warLevelOut,
  warProbScore,
  warSessionOut,
} from "./shared-ai-judgments";
import { computeAiSignals } from "./market-ai-analysis";
import { computeMethodTrials } from "./market-method-trials";
import { computePredictionPreview } from "./market-prediction-preview";
import { ensureTwiiIntraday, loadChannelIntraday } from "./market-intraday-index";
import { ensureYahooDailyBars } from "./market-daily-bars";
import { fetchIndexHistory } from "./market-index-history";
import { fetchIndexOhlcHistory } from "./market-weekly-outlook";
import { loadChannelSignal } from "./market-channel-inputs";
import { loadDowTheory } from "./market-dow-analysis";
import { loadSharedMarketSnapshot, sharedMarketStateKey } from "./market-market-snapshot";
import {
  cachedDownload,
  dlGet,
  dlParse,
  dlPut,
  fetchJson,
  latestIntradaySessionDate,
  latestQuoteBySymbol,
  loadIntradaySession,
  mdLabel,
  parseNum,
  parseTwsePrice,
  round2,
  storeIntradaySession,
  taipeiNowParts,
  type IntradayPointRow,
  type TxNightSession,
} from "./shared-market-runtime";
import {
  isoAddDays,
} from "./shared-etf-history";
import * as schema from "./schema";
import {
  desc,
  eq,
} from "drizzle-orm";
import {
  CHANNEL_KEY,
  type ChannelIntradayOut,
} from "./shared-simulation-engine";
import {
  fetchIndexOhlcWindow,
} from "./shared-backtest-model";
import {
  INDEX_HISTORY_MIN_MONTH_COVERAGE,
  type IndexOhlcDay,
} from "./shared-prediction-engine";
import {
  clamp,
} from "./shared-model-params";
import {
  labels as methodNames,
} from "./strategy-registry";
import {
  INTRADAY_CACHE_MS,
  dowPivotOut,
  type DowPivot,
  zigzagPivots,
} from "./shared-focus-market";
import {
  storeCtx,
} from "./action-context";

const warBarOut = z.object({
  time: z.string(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
});

const warPlanOut = z.object({
  key: z.enum(["primary", "backup", "add"]),
  title: z.string(),
  scenario: z.string(),
  triggerLabel: z.string(),
  triggerPrice: z.number().nullable(),
  triggerTxPrice: z.number().nullable(),
  action: z.string(),
  contracts: z.number().nullable(),
  stopPrice: z.number().nullable(),
  targetPrice: z.number().nullable(),
  invalidation: z.string(),
});

export const warRoomResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  generatedAt: z.string(),
  panel: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    contractMonth: z.string().nullable(),
    // DailyMarketReportFut report date (the day-session date);
    // the night leg's actual interval is in nightSession.
    dataDate: z.string().nullable(),
    fetchedAt: z.string(),
    // Shared market snapshot time this panel read.
    snapshotAt: z.string(),
    source: z.string(),
    // Why the day leg is not today's session (TAIFEX daily
    // report not yet published for today / non-trading day);
    // null when dataDate is today (Taipei).
    dayNote: z.string().nullable(),
    day: warSessionOut.nullable(),
    night: warSessionOut.nullable(),
    // Night-session identity + freshness (2026-12-16 fix): actual
    // trading interval label, stale/ongoing judgement shared with
    // the pre-open estimate card, and the night leg's own source.
    nightSession: z
      .object({
        label: z.string(),
        startDate: z.string(),
        endDate: z.string(),
        stale: z.boolean(),
        ongoing: z.boolean(),
        freshnessNote: z.string(),
        source: z.string(),
        // Taipei quote timestamp for live sources; null for the
        // settled daily-report row.
        quoteTime: z.string().nullable(),
        // Why a fallback source is in use; null on the primary.
        fallbackNote: z.string().nullable(),
      })
      .nullable(),
    // Settled comparison: the DailyMarketReportFut 盤後 row (the
    // latest night session the official daily report has
    // settled), shown alongside the live Yahoo/MIS quote so the
    // two are never confused. Null when the report has no row.
    nightSettled: z
      .object({
        label: z.string(),
        last: z.number(),
        change: z.number().nullable(),
        changePct: z.number().nullable(),
        source: z.string(),
      })
      .nullable(),
    // Yahoo ^TWII reference shown ONLY when TAIFEX fails, labelled
    // as the cash index, never as the futures price.
    fallbackIndex: z
      .object({
        value: z.number(),
        changePct: z.number().nullable(),
        date: z.string().nullable(),
        source: z.string(),
      })
      .nullable(),
  }),
  dimensions: z.array(warDimensionOut),
  composite: z
    .object({
      score: z.number(),
      band: z.enum(["strongDown", "down", "range", "up", "strongUp"]),
      bandLabel: z.string(),
      consistency: z.enum(["high", "mid", "low"]),
      consistencyLabel: z.string(),
      renormalized: z.boolean(),
      formula: z.string(),
    })
    .nullable(),
  // --- 第 2 批 (2026-12-16): 關鍵價位雷達 / 今日操作劇本 /
  // 最終交易策略. Radar levels are 加權指數點位 gathered from
  // levels the Space already computes （道氏關鍵價、轉折通道
  // 上下緣、均線） plus the classic pivot R/S ladder from the
  // prior completed session's official OHLC; txPrice shifts a
  // level by the labelled TX basis. The intraday script reads
  // Yahoo ^TWII 1-minute bars (delayed, labelled) aggregated to
  // 15-minute trend / 5-minute signal bars. Strategy plans are
  // rule-derived from the composite band + nearest radar levels
  // with concrete contract counts (user lifted the no-advice
  // rule 2026-12-16; final decision stays with the user and new
  // judgments need replay validation before going live — both
  // stated on the page).
  radar: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    referencePrice: z.number().nullable(),
    referenceLabel: z.string(),
    referenceDate: z.string().nullable(),
    basis: z.number().nullable(),
    basisLabel: z.string(),
    pivotBasisDate: z.string().nullable(),
    levels: z.array(warLevelOut),
    summary: z.string(),
    source: z.string(),
    fetchedAt: z.string(),
  }),
  intraday: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    date: z.string().nullable(),
    isToday: z.boolean(),
    fetchedAt: z.string(),
    source: z.string(),
    latest: z.number().nullable(),
    latestTime: z.string().nullable(),
    prevClose: z.number().nullable(),
    dayHigh: z.number().nullable(),
    dayLow: z.number().nullable(),
    bars15: z.array(warBarOut),
    bars5: z.array(warBarOut),
    trend15: z.object({
      direction: z.enum(["up", "down", "flat", "insufficient"]),
      label: z.string(),
      detail: z.string(),
    }),
    signal5: z.object({
      direction: z.enum(["up", "down", "flat", "insufficient"]),
      label: z.string(),
      detail: z.string(),
    }),
    script: z.array(
      z.object({
        title: z.string(),
        condition: z.string(),
        action: z.string(),
        price: z.number().nullable(),
        txPrice: z.number().nullable(),
      }),
    ),
  }),
  strategy: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    bias: z.enum(["long", "short", "range", "insufficient"]),
    biasLabel: z.string(),
    rationale: z.string(),
    plans: z.array(warPlanOut),
    riskNote: z.string(),
    validationNote: z.string(),
  }),
});

export type WarRoomOut = z.infer<typeof warRoomResponse>;

// TX front-month day/night legs with full OHLCV. Day leg: the
// TAIFEX daily report's 一般 row (front month = highest
// 一般-session volume, spread months excluded — same pick as
// fetchTaifexFutures). Night leg: the newest 盤後 session via
// the shared resolution layer (Yahoo Taiwan WTX& live quote
// primary since 2026-12-22, TAIFEX MIS backup, report 盤後 row
// as settled fallback with its own correctly-paired change vs
// the previous trading day's settlement; a fallback that is no
// longer the latest session is flagged stale in nightSession,
// with the live legs' failure reasons in fallbackNote). The
// report's settled night row also rides along separately as
// nightSettled for comparison. The report date and fetch time
// ride along so the page can state both.
export async function fetchTxPanel(): Promise<WarRoomOut["panel"]> {
  // 作戰室 view of the one shared market snapshot — the same TX
  // day/night/settled legs 日報/方法1/開盤前預估/AI read, with the
  // snapshot time as fetchedAt so every module can be compared.
  const market = await loadSharedMarketSnapshot();
  const tx = market.tx;
  const fetchedAt = market.snapshotAt;
  const reportSource = "期交所 DailyMarketReportFut（臺股期貨 TX）";
  const nightLeg = (
    night: TxNightSession | null,
  ): z.infer<typeof warSessionOut> | null =>
    night
      ? {
          open: night.open,
          high: night.high,
          low: night.low,
          last: night.last,
          volume: night.volume,
          // The night （盤後） session has no settlement price of
          // its own; the settle cell carries the comparison
          // settlement — the previous trading day's day-session
          // settlement the change pairs against — labelled
          // 對照結算 on the page instead of a blank 結算價.
          settle: night.base,
          change: night.change != null ? round2(night.change) : null,
          changePct:
            night.changePct != null ? round2(night.changePct) : null,
          changeBase:
            night.base != null
              ? `較前一交易日（${mdLabel(night.startDate)}）日盤結算價 ${night.base.toLocaleString("zh-TW")}`
              : "漲跌幅配對不到前一交易日結算價，留空不硬算",
        }
      : null;
  const nightSessionOf = (
    night: TxNightSession | null,
  ): WarRoomOut["panel"]["nightSession"] =>
    night
      ? {
          label: night.label,
          startDate: night.startDate,
          endDate: night.endDate,
          stale: night.stale,
          ongoing: night.ongoing,
          freshnessNote: night.freshnessNote,
          source: night.source,
          quoteTime: night.quoteTime,
          fallbackNote: night.fallbackNote,
        }
      : null;
  const nightSettledOf = (
    settled: TxNightSession | null,
  ): WarRoomOut["panel"]["nightSettled"] =>
    settled
      ? {
          label: settled.label,
          last: settled.last,
          change: settled.change != null ? round2(settled.change) : null,
          changePct:
            settled.changePct != null ? round2(settled.changePct) : null,
          source: settled.source,
        }
      : null;
  if (tx.day) {
    const night = tx.night;
    return {
      ok: true,
      error: null,
      contractMonth: night?.month || tx.month || null,
      dataDate: tx.reportDate,
      fetchedAt,
      snapshotAt: market.snapshotAt,
      source:
        night && night.source !== tx.nightSettled?.source
          ? `日盤：${reportSource}・夜盤：${night.source}`
          : reportSource,
      // The daily report lags the day close by hours; state that
      // plainly so the day leg does not read as silently old data.
      dayNote:
        tx.reportDate && tx.reportDate < taipeiNowParts().today
          ? `日盤為期交所每日行情最新公布的 ${tx.reportDate} 一般時段；${taipeiNowParts().today} 日盤每日行情尚未公布（或非交易日），夜盤為即時行情`
          : null,
      day: {
        open: tx.day.open,
        high: tx.day.high,
        low: tx.day.low,
        last: tx.day.last,
        volume: tx.day.volume,
        settle: tx.day.settle,
        change: tx.day.change,
        changePct: tx.day.changePct,
        changeBase: "較前一交易日結算價",
      },
      night: nightLeg(night),
      nightSession: nightSessionOf(night),
      nightSettled: nightSettledOf(tx.nightSettled),
      fallbackIndex: null,
    };
  }
  // Daily report unreachable. A live night quote still stands on
  // its own (day leg honestly empty); only when both fail does
  // the panel report failure with the Yahoo cash-index reference,
  // clearly labelled as not the futures.
  if (tx.night) {
    return {
      ok: true,
      error: `期交所每日行情抓取失敗（${tx.reportError ?? "未回應"}），日盤與已結算夜盤對照未取得；夜盤為即時行情（${tx.night.source}）`,
      contractMonth: tx.night.month || null,
      dataDate: null,
      fetchedAt,
      snapshotAt: market.snapshotAt,
      source: `夜盤：${tx.night.source}（日盤每日行情未取得）`,
      dayNote: "日盤每日行情未取得，僅顯示即時夜盤",
      day: null,
      night: nightLeg(tx.night),
      nightSession: nightSessionOf(tx.night),
      nightSettled: null,
      fallbackIndex: null,
    };
  }
  let fallbackIndex: WarRoomOut["panel"]["fallbackIndex"] = null;
  try {
    const { bars } = await ensureYahooDailyBars(
      "^TWII",
      "Asia/Taipei",
      isoAddDays(taipeiNowParts().today, -14),
    );
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    if (last) {
      fallbackIndex = {
        value: last.close,
        changePct:
          prev && prev.close > 0
            ? round2(((last.close - prev.close) / prev.close) * 100)
            : null,
        date: last.date,
        source: "Yahoo Finance ^TWII（加權指數參考，非台指期）",
      };
    }
  } catch {
    fallbackIndex = null;
  }
  return {
    ok: false,
    error: `台指期資料抓取失敗（期交所每日行情：${tx.reportError ?? "未回應"}${tx.nightNote ? `；${tx.nightNote}` : ""}）`,
    contractMonth: null,
    dataDate: null,
    fetchedAt,
    snapshotAt: market.snapshotAt,
    source: reportSource,
    dayNote: null,
    day: null,
    night: null,
    nightSession: null,
    nightSettled: null,
    fallbackIndex,
  };
}

// 三大法人拆分 from the shared market snapshot (one BFI82U parse
// for 方法1籌碼 and the war-room 籌碼面； amounts in 億元， rounded
// at this display layer as before).
async function fetchInstitutionalSplit(): Promise<{
  date: string | null;
  foreignYi: number | null;
  trustYi: number | null;
  dealerYi: number | null;
}> {
  const market = await loadSharedMarketSnapshot();
  const roundYi = (v: number | null) => (v == null ? null : round2(v));
  return {
    date: market.chips.date,
    foreignYi: roundYi(market.chips.foreignYi),
    trustYi: roundYi(market.chips.trustYi),
    dealerYi: roundYi(market.chips.dealerYi),
  };
}

type WarMinute = { minutes: number; time: string; price: number };

async function fetchWarIntraday(): Promise<{
  ok: boolean;
  error: string | null;
  date: string | null;
  isToday: boolean;
  fetchedAt: string;
  latest: number | null;
  latestTime: string | null;
  prevClose: number | null;
  points: WarMinute[];
}> {
  const fetchedAt = new Date().toISOString();
  const todayTaipei = taipeiNowParts().today;
  try {
    // Same stored ^TWII 1-minute bars as the channel chart; only
    // the new tail downloads (2026-12-23 入庫）.
    const { bars, prevClose } = await ensureTwiiIntraday();
    const date = bars[bars.length - 1]?.date ?? null;
    if (!date) throw new Error("Yahoo ^TWII 1 分鐘線無資料");
    const points: WarMinute[] = bars
      .filter((b) => b.date === date)
      .map((b) => ({
        minutes: b.minutes,
        time: `${String(Math.floor(b.minutes / 60)).padStart(2, "0")}:${String(b.minutes % 60).padStart(2, "0")}`,
        price: b.close,
      }));
    if (points.length === 0) throw new Error("Yahoo ^TWII 1 分鐘線無資料");
    return {
      ok: true,
      error: null,
      date,
      isToday: date === todayTaipei,
      fetchedAt,
      latest: points[points.length - 1]?.price ?? null,
      latestTime: points[points.length - 1]?.time ?? null,
      prevClose,
      points,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Yahoo Finance ^TWII 1 分鐘線抓取失敗（${err instanceof Error ? err.message : String(err)}），不以其他資料冒充盤中走勢`,
      date: null,
      isToday: false,
      fetchedAt,
      latest: null,
      latestTime: null,
      prevClose: null,
      points: [],
    };
  }
}

function warAggregateBars(
  points: WarMinute[],
  span: number,
): Array<z.infer<typeof warBarOut>> {
  const buckets = new Map<number, WarMinute[]>();
  for (const p of points) {
    const start = 540 + Math.floor((p.minutes - 540) / span) * span;
    const arr = buckets.get(start) ?? [];
    arr.push(p);
    buckets.set(start, arr);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, arr]) => {
      const prices = arr.map((p) => p.price);
      const hh = String(Math.floor(start / 60)).padStart(2, "0");
      const mm = String(start % 60).padStart(2, "0");
      return {
        time: `${hh}:${mm}`,
        open: arr[0]?.price ?? 0,
        high: Math.max(...prices),
        low: Math.min(...prices),
        close: arr[arr.length - 1]?.price ?? 0,
      };
    });
}

function warTrendRead(
  bars: Array<z.infer<typeof warBarOut>>,
  spanLabel: string,
  maWindow: number,
): WarRoomOut["intraday"]["trend15"] {
  if (bars.length < 3) {
    return {
      direction: "insufficient",
      label: "資料不足",
      detail: `${spanLabel}目前只有 ${bars.length} 根，至少 3 根才判勢，不估算。`,
    };
  }
  const last = bars[bars.length - 1];
  const anchor = bars[Math.max(0, bars.length - 4)];
  if (!last || !anchor) {
    return {
      direction: "insufficient",
      label: "資料不足",
      detail: `${spanLabel}資料不足，不估算。`,
    };
  }
  const window = bars.slice(-maWindow);
  const ma = window.reduce((s, b) => s + b.close, 0) / window.length;
  const slopePct = ((last.close - anchor.close) / anchor.close) * 100;
  const aboveMa = last.close > ma;
  const direction: "up" | "down" | "flat" =
    slopePct > 0.03 && aboveMa
      ? "up"
      : slopePct < -0.03 && !aboveMa
        ? "down"
        : "flat";
  const label =
    direction === "up" ? "偏多" : direction === "down" ? "偏空" : "震盪";
  return {
    direction,
    label,
    detail: `${spanLabel}最新 ${last.time} 收 ${round2(last.close).toLocaleString("zh-TW")}，${window.length} 根均線 ${round2(ma).toLocaleString("zh-TW")}（${aboveMa ? "站上" : "跌破"}），近 ${bars.length - Math.max(0, bars.length - 4)} 根斜率 ${slopePct >= 0 ? "+" : ""}${slopePct.toFixed(2)}%（±0.03% 為震盪帶，且須與均線同側才判方向）。`,
  };
}

function warFmt(n: number | null | undefined): string {
  return n == null ? "—" : round2(n).toLocaleString("zh-TW");
}

// 5-minute cache + in-flight dedupe: the cold aggregation waits on
// computeAiSignals (factor bundle + news sentiment), so repeat
// opens and the client's 2-minute refetch must not re-run it.
let warRoomCache: {
  at: number;
  stateKey: string;
  value: WarRoomOut;
} | null = null;
let warRoomInFlight: Promise<WarRoomOut> | null = null;

export async function loadWarRoom(ctx: Ctx): Promise<WarRoomOut> {
  // 5-minute result cache, invalidated by market-state change
  // (new night session / stale flip / new intl or index session)
  // so the dimensions never sit on yesterday's state beside a
  // fresh panel. The panel itself always reads the shared
  // snapshot via getWarRoomPanel.
  const market = await loadSharedMarketSnapshot();
  const stateKey = sharedMarketStateKey(market);
  if (
    warRoomCache &&
    warRoomCache.stateKey === stateKey &&
    Date.now() - warRoomCache.at < 5 * 60 * 1000
  ) {
    return warRoomCache.value;
  }
  if (warRoomInFlight) return warRoomInFlight;
  warRoomInFlight = loadWarRoomUncached(ctx)
    .then((value) => {
      warRoomCache = { at: Date.now(), stateKey, value };
      return value;
    })
    .finally(() => {
      warRoomInFlight = null;
    });
  return warRoomInFlight;
}

async function loadWarRoomUncached(ctx: Ctx): Promise<WarRoomOut> {
  const db = ctx.db<typeof schema>();
  const [
    panel,
    preview,
    trials,
    dow,
    inst,
    aiSignals,
    lstmRows,
    weeklyRows,
    channelRows,
    channelLive,
    judgmentRows,
    intradayRaw,
    ohlcDays,
  ] = await Promise.all([
    fetchTxPanel(),
    computePredictionPreview().catch(() => null),
    computeMethodTrials().catch(() => null),
    loadDowTheory(ctx).catch(() => null),
    fetchInstitutionalSplit().catch(() => null),
    computeAiSignals(ctx).catch(() => null),
    db
      .select()
      .from(schema.methodPredictions)
      .where(eq(schema.methodPredictions.method, "lstm"))
      .orderBy(desc(schema.methodPredictions.date))
      .limit(4)
      .catch(() => []),
    db
      .select()
      .from(schema.weeklyPredictions)
      .orderBy(desc(schema.weeklyPredictions.targetWeekEnd))
      .limit(4)
      .catch(() => []),
    db
      .select()
      .from(schema.simChannelState)
      .where(eq(schema.simChannelState.accountKey, CHANNEL_KEY))
      .orderBy(desc(schema.simChannelState.era))
      .limit(1)
      .catch(() => []),
    // Live-computed signal preferred over the state cache so a
    // rule change (five-k vote, 2026-12-21) shows immediately
    // instead of after the next closing batch rewrites the cache.
    loadChannelSignal(ctx).catch(() => null),
    db
      .select()
      .from(schema.aiDailyJudgments)
      .orderBy(
        desc(schema.aiDailyJudgments.date),
        desc(schema.aiDailyJudgments.generatedAt),
      )
      .limit(1)
      .catch(() => []),
    fetchWarIntraday(),
    fetchIndexOhlcWindow(
      ctx,
      isoAddDays(taipeiNowParts().today, -25),
      taipeiNowParts().today,
    ).catch(() => [] as IndexOhlcDay[]),
  ]);

  // --- 技術面 ---------------------------------------------------
  const techSignals: WarSignal[] = [];
  // 方法1技術子模型： base rate + technical adjustment from the
  // preview's own disclosed signal list.
  {
    const baseSig = preview?.signals.find((s) =>
      s.name.startsWith("基礎機率"),
    );
    const techSig = preview?.signals.find((s) =>
      s.name.startsWith("技術面"),
    );
    const base = baseSig ? parseNum(baseSig.value.replace("%", "")) : null;
    const prob =
      base != null && techSig ? clamp(base + techSig.adjustment, 5, 95) : null;
    techSignals.push({
      label: "方法1・大盤模型技術子模型",
      weight: 10,
      score: prob != null ? warProbScore(prob) : null,
      value:
        prob != null
          ? `上漲機率 ${prob.toFixed(1)}%（基礎 ${base?.toFixed(1)}%＋技術調整 ${techSig && techSig.adjustment >= 0 ? "+" : ""}${techSig?.adjustment} 點）`
          : "資料不足（方法1試算未取得）",
      source: "證交所 FMTQIK 加權指數歷史（方法1試算）",
      date: preview?.asOf ?? null,
    });
  }
  const trialSignal = (
    label: string,
    weight: number,
    leg: { probability: number; direction: string } | null | undefined,
    extra: string,
  ): WarSignal => ({
    label,
    weight,
    score: leg ? warProbScore(leg.probability) : null,
    value: leg
      ? `上漲機率 ${leg.probability.toFixed(1)}%（${leg.direction === "up" ? "偏漲" : leg.direction === "down" ? "偏跌" : "持平"}）${extra}`
      : "資料不足（試算未取得）",
    source: "加權指數日線即時試算（與成績頁同一試算）",
    date: trials?.asOf ?? null,
  });
  techSignals.push(
    trialSignal(
      "方法3・技術指標投票",
      15,
      trials?.tech,
      trials?.tech
        ? `，八票 漲 ${trials.tech.upVotes}／跌 ${trials.tech.downVotes}／平 ${trials.tech.flatVotes}`
        : "",
    ),
  );
  techSignals.push(
    trialSignal(
      "方法4・ARIMAX",
      10,
      trials?.arima,
      trials?.arima ? `，${trials.arima.order}` : "",
    ),
  );
  {
    const usable = lstmRows.filter((r) => !r.dataQuality);
    const latestDate = usable[0]?.date ?? null;
    const row =
      usable.find((r) => r.date === latestDate && r.kind === "final") ??
      usable[0];
    techSignals.push({
      label: "方法5・LSTM（最新鎖定）",
      weight: 10,
      score:
        row?.probability != null ? warProbScore(row.probability) : null,
      value: row
        ? row.probability != null
          ? `目標日 ${row.date} ${row.kind === "final" ? "定案" : "初估"}上漲機率 ${row.probability.toFixed(1)}%`
          : `目標日 ${row.date} 鎖定無機率值，無法換算`
        : "尚無鎖定紀錄",
      source: "method_predictions 鎖定紀錄（AI 序列預測，鎖定時產生）",
      date: row?.date ?? null,
    });
  }
  {
    const latestWeek = weeklyRows[0]?.targetWeekEnd ?? null;
    const rows = weeklyRows.filter((r) => r.targetWeekEnd === latestWeek);
    const meanExpected =
      rows.length > 0
        ? rows.reduce((s, r) => s + r.expectedPct, 0) / rows.length
        : null;
    techSignals.push({
      label: methodNames.weekly,
      weight: 5,
      score:
        meanExpected != null
          ? Math.round(clamp(meanExpected * 50, -100, 100) * 10) / 10
          : null,
      value:
        meanExpected != null
          ? `目標週至 ${latestWeek}，${rows.length} 個窗口平均期望週漲跌 ${meanExpected >= 0 ? "+" : ""}${meanExpected.toFixed(2)}%（±2% 換算滿分）`
          : "尚無週期望值鎖定",
      source: "weekly_predictions 鎖定紀錄（週五鎖定）",
      date: latestWeek,
    });
  }
  techSignals.push(trialSignal("方法7・HHT", 15, trials?.hht, ""));
  techSignals.push(
    trialSignal("方法8・布林帶均值回歸", 10, trials?.bbands, ""),
  );
  {
    const primary = dow?.primary ?? null;
    const dirScore = (d: string | undefined): number | null =>
      d === "up" ? 60 : d === "down" ? -60 : d === "range" ? 0 : null;
    techSignals.push({
      label: "道氏理論・主要趨勢",
      weight: 10,
      score: primary ? dirScore(primary.direction) : null,
      value: primary
        ? `主要 ${primary.label}／次級 ${dow?.secondary?.label ?? "—"}／小型 ${dow?.minor?.label ?? "—"}（方向換算：多頭 +60、盤整 0、空頭 −60）`
        : "資料不足（道氏判定未取得）",
      source: "道氏頁判定（加權指數近兩年轉折點）",
      date: dow?.asOf ?? null,
    });
  }
  {
    const ch = channelRows[0];
    const live = channelLive?.latest ?? null;
    const target = live?.target ?? ch?.signalTarget ?? null;
    const signalDate = live?.date ?? ch?.signalDate ?? null;
    const ruleText = live
      ? live.rule === "vote5"
        ? `五 k 投票 ${live.votes}/5 票`
        : "k=3"
      : ch?.signalRule === "vote5"
        ? `五 k 投票 ${ch.bullishVotes ?? "—"}/5 票`
        : "k=3";
    techSignals.push({
      label: "轉折通道方向",
      weight: 15,
      score: target == null ? null : target >= CHANNEL_TARGET_BULLISH ? 60 : -60,
      value:
        target != null
          ? `${signalDate ?? ""} 收盤訊號（${ruleText}）目標 ${target} 倍（${target >= CHANNEL_TARGET_BULLISH ? "偏多" : "偏空，仍做多半倉"}；方向換算 ±60）`
          : "尚無轉折通道訊號狀態",
      source: "模擬交易轉折通道帳（ATR14、五 k 投票，2026-12-21 起；收盤後算）",
      date: signalDate,
    });
  }

  // --- 籌碼面 ---------------------------------------------------
  const chipsSignals: WarSignal[] = [];
  const instSignal = (
    label: string,
    weight: number,
    netYi: number | null | undefined,
  ): WarSignal => ({
    label,
    weight,
    // Same scale as 方法1's 法人 adjustment: adj = clamp(netYi ×
    // 0.015, ±5) on the 外資+投信 sum; per-party here, disclosed.
    score:
      netYi != null
        ? Math.round(clamp(netYi * 0.3, -100, 100) * 10) / 10
        : null,
    value:
      netYi != null
        ? `${netYi >= 0 ? "買超" : "賣超"} ${Math.abs(netYi).toLocaleString("zh-TW")} 億元`
        : "資料未取得（證交所三大法人未回傳）",
    source: "證交所三大法人買賣金額統計 BFI82U",
    date: inst?.date ?? null,
  });
  chipsSignals.push(instSignal("三大法人・外資", 25, inst?.foreignYi));
  chipsSignals.push(instSignal("三大法人・投信", 15, inst?.trustYi));
  chipsSignals.push(instSignal("三大法人・自營商", 10, inst?.dealerYi));
  // 方法1籌碼子訊號： reuse the preview's disclosed adjustments,
  // rescaled by each signal's own cap (融資 ±3、P/C ±4、夜盤 ±4).
  const previewChipSignal = (
    label: string,
    weight: number,
    namePrefix: string,
    cap: number,
  ): WarSignal => {
    const sig = preview?.signals.find((s) => s.name.startsWith(namePrefix));
    const missing = !sig || sig.value === "資料未取得";
    return {
      label,
      weight,
      score: missing
        ? null
        : Math.round(clamp((sig.adjustment / cap) * 100, -100, 100) * 10) /
          10,
      value: sig
        ? `${sig.value}（方法1調整 ${sig.adjustment >= 0 ? "+" : ""}${sig.adjustment} 點，上限 ±${cap}）`
        : "資料不足（方法1試算未取得）",
      source: sig?.note ?? "方法1試算訊號",
      date: preview?.asOf ?? null,
    };
  };
  chipsSignals.push(
    previewChipSignal("方法1・融資餘額增減", 15, "籌碼面（融資", 3),
  );
  chipsSignals.push(
    previewChipSignal("方法1・選擇權 P/C 比", 15, "選擇權 P/C", 4),
  );
  chipsSignals.push(
    previewChipSignal("方法1・台指期夜盤", 20, "台指期夜盤", 4),
  );

  // --- 消息面 ---------------------------------------------------
  const newsSignals: WarSignal[] = [];
  {
    const scores = (aiSignals?.rows ?? [])
      .map((r) => r.factors.find((f) => f.key === "news")?.score ?? null)
      .filter((s): s is number => s != null);
    const mean =
      scores.length > 0
        ? scores.reduce((s, v) => s + v, 0) / scores.length
        : null;
    newsSignals.push({
      label: "AI五因子・新聞情境（觀察名單平均）",
      weight: 60,
      score: mean != null ? warProbScore(mean) : null,
      value:
        mean != null
          ? `有公告評分的 ${scores.length} 檔平均 ${mean.toFixed(1)} 分（0–100，50 為中性）`
          : "資料不足（觀察名單近 45 日無可評分公告，或 AI 情緒評分未回應）",
      source: "AI研判五因子新聞情境（MOPS 重大訊息 AI 情緒評分）",
      date: aiSignals?.asOf ?? null,
    });
  }
  {
    const row = judgmentRows[0];
    let up = 0;
    let down = 0;
    let flat = 0;
    let parsed = false;
    if (row) {
      try {
        const payload = JSON.parse(row.payload) as {
          watchLevels?: Array<{ direction?: string }>;
        };
        for (const w of payload.watchLevels ?? []) {
          if (w.direction === "up") up += 1;
          else if (w.direction === "down") down += 1;
          else if (w.direction === "flat") flat += 1;
        }
        parsed = up + down + flat > 0;
      } catch {
        parsed = false;
      }
    }
    const phaseLabel =
      row?.phase === "pre"
        ? "盤前研判"
        : row?.phase === "post"
          ? "盤後復盤"
          : row?.phase === "weekly"
            ? "週五週報"
            : "";
    newsSignals.push({
      label: "每日 AI 綜合研判・跡象分布",
      weight: 40,
      score: parsed
        ? Math.round(((up - down) / (up + down + flat)) * 1000) / 10
        : null,
      value: row
        ? parsed
          ? `${row.date} ${phaseLabel}：偏多跡象 ${up} 檔、偏空 ${down} 檔、中性 ${flat} 檔${row.headline ? `（${row.headline}）` : ""}`
          : `${row.date} ${phaseLabel}無跡象分布資料`
        : "尚無每日研判紀錄",
      source: "AI研判頁每日綜合研判（產生當下快照）",
      date: row?.date ?? null,
    });
  }

  const dimensions = [
    warDimension("tech", "技術面", 40, techSignals),
    warDimension("chips", "籌碼面", 35, chipsSignals),
    warDimension("news", "消息面", 25, newsSignals),
  ];

  const availDims = dimensions.filter(
    (d): d is WarDimension & { score: number } => d.score != null,
  );
  let composite: WarRoomOut["composite"] = null;
  if (availDims.length > 0) {
    const weightSum = availDims.reduce((s, d) => s + d.weightPct, 0);
    const raw =
      availDims.reduce((s, d) => s + d.weightPct * d.score, 0) / weightSum;
    const score = Math.round(raw);
    const band =
      score >= 60
        ? "strongUp"
        : score >= 20
          ? "up"
          : score <= -60
            ? "strongDown"
            : score <= -20
              ? "down"
              : "range";
    const bandLabel =
      band === "strongUp"
        ? "強多"
        : band === "up"
          ? "偏多"
          : band === "strongDown"
            ? "強空"
            : band === "down"
              ? "偏空"
              : "震盪";
    const dirCounts = new Map<string, number>();
    for (const d of availDims) {
      if (d.direction) dirCounts.set(d.direction, (dirCounts.get(d.direction) ?? 0) + 1);
    }
    const maxAgree = Math.max(0, ...dirCounts.values());
    const consistency =
      availDims.length === 3 && maxAgree === 3
        ? "high"
        : maxAgree >= 2
          ? "mid"
          : "low";
    composite = {
      score,
      band,
      bandLabel,
      consistency,
      consistencyLabel:
        consistency === "high" ? "高" : consistency === "mid" ? "中" : "低",
      renormalized: availDims.length < 3,
      formula:
        "綜合 = 0.40 × 技術面 + 0.35 × 籌碼面 + 0.25 × 消息面（每維為 −100～+100 有號分數）",
    };
  }

  // --- 關鍵價位雷達 (第 2 批) ------------------------------------
  const nowParts = taipeiNowParts();
  const referencePrice =
    intradayRaw.ok && intradayRaw.latest != null
      ? intradayRaw.latest
      : (dow?.close ?? null);
  const referenceLabel =
    intradayRaw.ok && intradayRaw.latest != null
      ? `加權指數 ${intradayRaw.date ?? ""} ${intradayRaw.latestTime ?? ""}（Yahoo ^TWII 1 分鐘線，延遲）`
      : dow?.close != null
        ? `加權指數 ${dow.asOf ?? ""}${dow.live ? "盤中" : "收盤"}（證交所 FMTQIK／MIS）`
        : "參考價未取得";
  const referenceDate =
    intradayRaw.ok && intradayRaw.latest != null
      ? intradayRaw.date
      : (dow?.asOf ?? null);
  // Basis must pair same-date legs: TAIFEX day-session last vs
  // the same session's official TAIEX close. Pairing the latest
  // TX print with a later index close fabricates a four-digit
  // basis whenever the TAIFEX daily file lags a session.
  const basisIndexClose =
    panel.dataDate != null
      ? (ohlcDays.find((d) => d.date === panel.dataDate)?.close ??
        (dow?.asOf === panel.dataDate ? dow.close : null))
      : null;
  const txDayLast = panel.day?.last ?? null;
  const basis =
    panel.ok && txDayLast != null && basisIndexClose != null
      ? round2(txDayLast - basisIndexClose)
      : null;
  const basisLabel =
    basis != null
      ? `台指期基差 ${basis >= 0 ? "+" : "−"}${warFmt(Math.abs(basis))} 點（期交所 ${panel.dataDate ?? ""} 日盤最後成交 ${warFmt(txDayLast)} − 證交所同日加權收盤 ${warFmt(basisIndexClose)}；基差盤中會變動，換算價僅供下單對照）`
      : "台指期基差未取得（期交所面板或同日指數收盤缺一），不換算台指期價位";
  // Pivot basis: last completed session. Before today's close
  // that is the prior session; after the close (or on a
  // non-trading day) it is the latest stored session, so the
  // ladder already points at the next session.
  const pivotDay =
    [...ohlcDays]
      .sort((a, b) => a.date.localeCompare(b.date))
      .filter(
        (d) =>
          d.date < nowParts.today ||
          (d.date === nowParts.today && nowParts.minutes >= 810),
      )
      .pop() ?? null;
  type RawLevel = {
    key: string;
    label: string;
    price: number;
    date: string | null;
    source: string;
    kind: z.infer<typeof warLevelOut>["kind"];
  };
  const rawLevels: RawLevel[] = [];
  if (pivotDay) {
    const p = (pivotDay.high + pivotDay.low + pivotDay.close) / 3;
    const range = pivotDay.high - pivotDay.low;
    const pivotSource = `樞軸點（${pivotDay.date} 官方高低收，證交所 MI_5MINS_HIST）`;
    rawLevels.push(
      { key: "r3", label: "R3", price: pivotDay.high + 2 * (p - pivotDay.low), date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "r2", label: "R2", price: p + range, date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "r1", label: "R1", price: 2 * p - pivotDay.low, date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "pivot", label: "樞軸 P", price: p, date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "s1", label: "S1", price: 2 * p - pivotDay.high, date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "s2", label: "S2", price: p - range, date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "s3", label: "S3", price: pivotDay.low - 2 * (pivotDay.high - p), date: pivotDay.date, source: pivotSource, kind: "pivot" },
      { key: "prev-high", label: "前一交易日高點", price: pivotDay.high, date: pivotDay.date, source: "證交所 MI_5MINS_HIST 官方日線", kind: "session" },
      { key: "prev-low", label: "前一交易日低點", price: pivotDay.low, date: pivotDay.date, source: "證交所 MI_5MINS_HIST 官方日線", kind: "session" },
      { key: "prev-close", label: "前一交易日收盤", price: pivotDay.close, date: pivotDay.date, source: "證交所 MI_5MINS_HIST 官方日線", kind: "session" },
    );
  }
  for (const lv of dow?.levels ?? []) {
    rawLevels.push({
      key: `dow-${lv.label}`,
      label: lv.label,
      price: lv.value,
      date: lv.date,
      source: "道氏頁關鍵價（證交所 FMTQIK）",
      kind: "dow",
    });
  }
  const channelRow = channelRows[0];
  const channelLiveLatest = channelLive?.latest ?? null;
  const channelBounds = channelLiveLatest
    ? {
        upper: channelLiveLatest.upper,
        mid: channelLiveLatest.mid,
        lower: channelLiveLatest.lower,
        date: channelLiveLatest.date as string | null,
      }
    : channelRow
      ? {
          upper: channelRow.channelUpper,
          mid: channelRow.channelMid,
          lower: channelRow.channelLower,
          date: channelRow.signalDate,
        }
      : null;
  const channelBoundSource =
    "轉折通道 k=3 參考通道（ATR14，收盤後算；目標自 2026-12-21 起由五 k 投票決定）";
  if (channelBounds?.upper != null) {
    rawLevels.push({ key: "channel-upper", label: "轉折通道參考上緣（k=3）", price: channelBounds.upper, date: channelBounds.date, source: channelBoundSource, kind: "channel" });
  }
  if (channelBounds?.mid != null) {
    rawLevels.push({ key: "channel-mid", label: "轉折通道參考中軸 S（k=3）", price: channelBounds.mid, date: channelBounds.date, source: channelBoundSource, kind: "channel" });
  }
  if (channelBounds?.lower != null) {
    rawLevels.push({ key: "channel-lower", label: "轉折通道參考下緣（k=3）", price: channelBounds.lower, date: channelBounds.date, source: channelBoundSource, kind: "channel" });
  }
  if (dow?.minor?.ma5 != null) {
    rawLevels.push({ key: "ma5", label: "5 日線", price: dow.minor.ma5, date: dow.asOf, source: "道氏頁均線（證交所 FMTQIK）", kind: "ma" });
  }
  if (dow?.minor?.ma10 != null) {
    rawLevels.push({ key: "ma10", label: "10 日線", price: dow.minor.ma10, date: dow.asOf, source: "道氏頁均線（證交所 FMTQIK）", kind: "ma" });
  }
  const ma60 = dow?.chart[dow.chart.length - 1]?.ma60 ?? null;
  if (ma60 != null) {
    rawLevels.push({ key: "ma60", label: "60 日線", price: ma60, date: dow?.asOf ?? null, source: "道氏頁均線（證交所 FMTQIK）", kind: "ma" });
  }
  const seenLevel = new Set<string>();
  const levels: Array<z.infer<typeof warLevelOut>> =
    referencePrice == null
      ? []
      : rawLevels
          .filter((lv) => {
            const id = `${lv.label}@${round2(lv.price)}`;
            if (seenLevel.has(id) || !Number.isFinite(lv.price) || lv.price <= 0) return false;
            seenLevel.add(id);
            return true;
          })
          .map((lv) => {
            const distancePoints = round2(lv.price - referencePrice);
            return {
              key: lv.key,
              label: lv.label,
              price: round2(lv.price),
              txPrice: basis != null ? round2(lv.price + basis) : null,
              date: lv.date,
              source: lv.source,
              kind: lv.kind,
              distancePoints,
              distancePct: round2((distancePoints / referencePrice) * 100),
              position:
                Math.abs(distancePoints) < 0.5
                  ? ("at" as const)
                  : distancePoints > 0
                    ? ("above" as const)
                    : ("below" as const),
            };
          })
          .sort((a, b) => b.price - a.price);
  const aboveLevels = levels.filter((l) => l.position === "above");
  const belowLevels = levels.filter((l) => l.position === "below");
  const nearestAbove = aboveLevels[aboveLevels.length - 1] ?? null;
  const nearestBelow = belowLevels[0] ?? null;
  const r1 = levels.find((l) => l.key === "r1") ?? null;
  const s1 = levels.find((l) => l.key === "s1") ?? null;
  const radar: WarRoomOut["radar"] = {
    ok: referencePrice != null && levels.length > 0,
    error:
      referencePrice == null
        ? "加權指數參考價未取得（Yahoo 1 分鐘線與證交所歷史皆無回應），雷達不以估算填補"
        : levels.length === 0
          ? "關鍵價位來源皆未取得（樞軸、道氏、轉折通道、均線），雷達不以估算填補"
          : null,
    referencePrice: referencePrice != null ? round2(referencePrice) : null,
    referenceLabel,
    referenceDate,
    basis,
    basisLabel,
    pivotBasisDate: pivotDay?.date ?? null,
    levels,
    summary:
      referencePrice != null && levels.length > 0
        ? `現價 ${warFmt(referencePrice)}：上方最近 ${nearestAbove ? `${nearestAbove.label} ${warFmt(nearestAbove.price)}（+${warFmt(nearestAbove.distancePoints)} 點）` : "無"}，下方最近 ${nearestBelow ? `${nearestBelow.label} ${warFmt(nearestBelow.price)}（${warFmt(nearestBelow.distancePoints)} 點）` : "無"}${r1 ? `；R1 ${warFmt(r1.price)} 在現價${r1.position === "above" ? "上方" : r1.position === "below" ? "下方" : "附近"}` : ""}${s1 ? `，S1 ${warFmt(s1.price)} 在現價${s1.position === "above" ? "上方" : s1.position === "below" ? "下方" : "附近"}` : ""}。`
        : "關鍵價位雷達資料不足，見缺因。",
    source:
      "樞軸 R/S：證交所 MI_5MINS_HIST 前一完成交易日高低收；道氏關鍵價與均線：證交所 FMTQIK；轉折通道：Space 既有訊號狀態；參考價與基差如上標示",
    fetchedAt: new Date().toISOString(),
  };

  // --- 今日操作劇本 (第 2 批): 15 分判斷勢、5 分找訊號 ------------
  const bars15 = warAggregateBars(intradayRaw.points, 15);
  const bars5 = warAggregateBars(intradayRaw.points, 5);
  const trend15 = intradayRaw.ok
    ? warTrendRead(bars15, "15 分鐘", 4)
    : { direction: "insufficient" as const, label: "資料不足", detail: intradayRaw.error ?? "1 分鐘線未取得" };
  const signal5 = intradayRaw.ok
    ? warTrendRead(bars5, "5 分鐘", 6)
    : { direction: "insufficient" as const, label: "資料不足", detail: intradayRaw.error ?? "1 分鐘線未取得" };
  const bias: WarRoomOut["strategy"]["bias"] = !composite
    ? "insufficient"
    : composite.band === "up" || composite.band === "strongUp"
      ? "long"
      : composite.band === "down" || composite.band === "strongDown"
        ? "short"
        : "range";
  const baseContracts =
    composite == null ? 1 : Math.abs(composite.score) >= 60 ? 2 : 1;
  const buffer =
    referencePrice != null ? Math.max(30, Math.round(referencePrice * 0.001)) : 30;
  const resistance = r1?.position === "above" ? r1 : nearestAbove;
  const support = s1?.position === "below" ? s1 : nearestBelow;
  // Next level beyond the chosen resistance/support (the chosen
  // level is R1/S1 when available, not necessarily the nearest,
  // so index-based picks can land back on the trigger itself).
  const secondAbove = resistance
    ? (aboveLevels.filter((l) => l.price > resistance.price).pop() ?? null)
    : null;
  const secondBelow = support
    ? (belowLevels.find((l) => l.price < support.price) ?? null)
    : null;
  const txText = (txPrice: number | null): string =>
    txPrice != null ? `（台指期換算 ${warFmt(txPrice)}）` : "";
  const txOf = (price: number | null | undefined): number | null =>
    price != null && basis != null ? round2(price + basis) : null;
  const script: WarRoomOut["intraday"]["script"] = [];
  if (composite && radar.ok) {
    script.push({
      title: "先判勢（15 分鐘）",
      condition: `綜合方向 ${composite.score >= 0 ? "+" : "−"}${Math.abs(composite.score)}（${composite.bandLabel}、一致性${composite.consistencyLabel}）；15 分鐘趨勢${trend15.label}。`,
      action:
        bias === "short"
          ? `主方向做空：反彈不追多，等價格靠近壓力再空；15 分鐘趨勢轉偏多且站上 ${resistance ? warFmt(resistance.price + buffer) : "壓力上方"} 前不翻多。`
          : bias === "long"
            ? `主方向做多：回檔不追空，等價格回測支撐再買；15 分鐘趨勢轉偏空且跌破 ${support ? warFmt(support.price - buffer) : "支撐下方"} 前不翻空。`
            : `綜合震盪：區間操作，靠近支撐買、靠近壓力賣，不在區間中段追價；15 分鐘趨勢同向突破區間邊緣才改趨勢單。`,
      price: referencePrice,
      txPrice: txOf(referencePrice),
    });
    script.push({
      title: "再找訊號（5 分鐘）",
      condition: `5 分鐘訊號${signal5.label}；${signal5.detail}`,
      action:
        bias === "short"
          ? `等 5 分鐘反彈到壓力附近出現轉弱（收盤跌破 5 分鐘均線或前一根低點）才進場做空 ${baseContracts} 口，不在急跌中追空。`
          : bias === "long"
            ? `等 5 分鐘回測支撐附近出現轉強（收盤站上 5 分鐘均線或前一根高點）才進場做多 ${baseContracts} 口，不在急漲中追多。`
            : `區間邊緣才出手：5 分鐘在支撐附近轉強買 1 口、在壓力附近轉弱賣出或做空 1 口，中段不做。`,
      price: intradayRaw.latest,
      txPrice: txOf(intradayRaw.latest),
    });
    if (resistance) {
      script.push({
        title: `反彈近 ${resistance.label}（${warFmt(resistance.price)}）`,
        condition: `現價距 ${resistance.label} ${warFmt(Math.abs(resistance.distancePoints))} 點（${resistance.distancePct >= 0 ? "+" : ""}${resistance.distancePct}%）。`,
        action:
          bias === "short"
            ? `在 ${warFmt(resistance.price)} 附近分批做空 ${baseContracts} 口${txText(resistance.txPrice)}；5 分鐘收盤站上 ${warFmt(resistance.price + buffer)}（壓力＋${buffer} 點緩衝）停損出場。`
            : bias === "long"
              ? `不預先放空；5 分鐘收盤站上 ${warFmt(resistance.price + buffer)} 才追多或加碼 1 口，站不上就等回測支撐。`
              : `區間上緣：多單減碼，或在 ${warFmt(resistance.price)} 附近做空 1 口；站上 ${warFmt(resistance.price + buffer)} 停損。`,
        price: resistance.price,
        txPrice: resistance.txPrice,
      });
    }
    if (support) {
      script.push({
        title: `回測 ${support.label}（${warFmt(support.price)}）`,
        condition: `現價距 ${support.label} ${warFmt(Math.abs(support.distancePoints))} 點（${support.distancePct}%）。`,
        action:
          bias === "long"
            ? `在 ${warFmt(support.price)} 附近分批做多 ${baseContracts} 口${txText(support.txPrice)}；5 分鐘收盤跌破 ${warFmt(support.price - buffer)}（支撐−${buffer} 點緩衝）停損出場。`
            : bias === "short"
              ? `不預先抄底；5 分鐘收盤跌破 ${warFmt(support.price - buffer)} 後等反彈不過 ${warFmt(support.price)} 再加空 1 口。`
              : `區間下緣：在 ${warFmt(support.price)} 附近買進 1 口；跌破 ${warFmt(support.price - buffer)} 停損。`,
        price: support.price,
        txPrice: support.txPrice,
      });
    }
  }
  const intraday: WarRoomOut["intraday"] = {
    ok: intradayRaw.ok,
    error: intradayRaw.error,
    date: intradayRaw.date,
    isToday: intradayRaw.isToday,
    fetchedAt: intradayRaw.fetchedAt,
    source: `Yahoo Finance ^TWII 1 分鐘線（延遲行情，資料時間 ${intradayRaw.date ?? "—"} ${intradayRaw.latestTime ?? "—"}，抓取時間見頁面；證交所公開盤中圖只有 5 分鐘線，1 分鐘線沿用 Space 既有 Yahoo 通道）`,
    latest: intradayRaw.latest,
    latestTime: intradayRaw.latestTime,
    // Official prior-session close (TWSE) over Yahoo's meta
    // previousClose, which can disagree with the official close.
    prevClose:
      (intradayRaw.date != null
        ? [...ohlcDays]
            .sort((a, b) => a.date.localeCompare(b.date))
            .filter((d) => intradayRaw.date != null && d.date < intradayRaw.date)
            .pop()?.close
        : undefined) ?? intradayRaw.prevClose,
    dayHigh:
      intradayRaw.points.length > 0
        ? Math.max(...intradayRaw.points.map((p) => p.price))
        : null,
    dayLow:
      intradayRaw.points.length > 0
        ? Math.min(...intradayRaw.points.map((p) => p.price))
        : null,
    bars15: bars15.slice(-16),
    bars5: bars5.slice(-24),
    trend15,
    signal5,
    script,
  };

  // --- 最終交易策略 (第 2 批): 主要 / 備用 / 加碼 ------------------
  const plans: WarRoomOut["strategy"]["plans"] = [];
  if (composite && radar.ok && resistance && support) {
    if (bias === "short") {
      plans.push(
        {
          key: "primary",
          title: "主要策略・反彈近壓力做空",
          scenario: `綜合 ${composite.score}（${composite.bandLabel}），主劇本是反彈靠近 ${resistance.label} ${warFmt(resistance.price)} 時做空，不追殺低點。`,
          triggerLabel: `${resistance.label} 壓力`,
          triggerPrice: resistance.price,
          triggerTxPrice: resistance.txPrice,
          action: `做空 ${baseContracts} 口（大台 TX${resistance.txPrice != null ? `；台指期換算價 ${warFmt(resistance.txPrice)} 附近分批` : ""}）`,
          contracts: baseContracts,
          stopPrice: round2(resistance.price + buffer),
          targetPrice: support.price,
          invalidation: `15 分鐘收盤站上 ${warFmt(resistance.price + buffer)}，或綜合方向回到 −19 以上，空單出場、不再加空。`,
        },
        {
          key: "backup",
          title: "備用策略・跌破支撐後反彈不過再空",
          scenario: `若價格不反彈、直接跌破 ${support.label} ${warFmt(support.price)}，等反彈回測 ${warFmt(support.price)} 不過（支撐轉壓力）再空，避免跌破當下追空。`,
          triggerLabel: `${support.label} 支撐轉壓力`,
          triggerPrice: support.price,
          triggerTxPrice: support.txPrice,
          action: "做空 1 口",
          contracts: 1,
          stopPrice: round2(support.price + buffer),
          targetPrice: secondBelow?.price ?? s1?.price ?? null,
          invalidation: `5 分鐘收盤站回 ${warFmt(support.price + buffer)} 之上，備用空單出場。`,
        },
        {
          key: "add",
          title: "加碼策略・趨勢續空加 1 口",
          scenario: `主要空單已進場且 15 分鐘趨勢仍偏空、5 分鐘跌破 ${support.label} ${warFmt(support.price)} 時加碼；總口數 ${baseContracts + 1} 口。`,
          triggerLabel: `跌破 ${support.label}`,
          triggerPrice: support.price,
          triggerTxPrice: support.txPrice,
          action: `加空 1 口（總計 ${baseContracts + 1} 口），原空單停損下移到進場價附近`,
          contracts: 1,
          stopPrice: resistance.price,
          targetPrice: secondBelow?.price ?? null,
          invalidation: `價格站回 ${warFmt(resistance.price)} 之上，全部空單出場。`,
        },
      );
    } else if (bias === "long") {
      plans.push(
        {
          key: "primary",
          title: "主要策略・回測支撐做多",
          scenario: `綜合 +${composite.score}（${composite.bandLabel}），主劇本是回檔靠近 ${support.label} ${warFmt(support.price)} 時做多，不追高。`,
          triggerLabel: `${support.label} 支撐`,
          triggerPrice: support.price,
          triggerTxPrice: support.txPrice,
          action: `做多 ${baseContracts} 口（大台 TX${support.txPrice != null ? `；台指期換算價 ${warFmt(support.txPrice)} 附近分批` : ""}）`,
          contracts: baseContracts,
          stopPrice: round2(support.price - buffer),
          targetPrice: resistance.price,
          invalidation: `15 分鐘收盤跌破 ${warFmt(support.price - buffer)}，或綜合方向回到 +19 以下，多單出場、不再加碼。`,
        },
        {
          key: "backup",
          title: "備用策略・突破壓力後回測不破再多",
          scenario: `若價格不回檔、直接站上 ${resistance.label} ${warFmt(resistance.price)}，等回測 ${warFmt(resistance.price)} 不破（壓力轉支撐）再多，避免突破當下追高。`,
          triggerLabel: `${resistance.label} 壓力轉支撐`,
          triggerPrice: resistance.price,
          triggerTxPrice: resistance.txPrice,
          action: "做多 1 口",
          contracts: 1,
          stopPrice: round2(resistance.price - buffer),
          targetPrice: secondAbove?.price ?? r1?.price ?? null,
          invalidation: `5 分鐘收盤跌回 ${warFmt(resistance.price - buffer)} 之下，備用多單出場。`,
        },
        {
          key: "add",
          title: "加碼策略・趨勢續多加 1 口",
          scenario: `主要多單已進場且 15 分鐘趨勢仍偏多、5 分鐘站上 ${resistance.label} ${warFmt(resistance.price)} 時加碼；總口數 ${baseContracts + 1} 口。`,
          triggerLabel: `站上 ${resistance.label}`,
          triggerPrice: resistance.price,
          triggerTxPrice: resistance.txPrice,
          action: `加多 1 口（總計 ${baseContracts + 1} 口），原多單停損上移到進場價附近`,
          contracts: 1,
          stopPrice: support.price,
          targetPrice: secondAbove?.price ?? null,
          invalidation: `價格跌回 ${warFmt(support.price)} 之下，全部多單出場。`,
        },
      );
    } else {
      plans.push(
        {
          key: "primary",
          title: "主要策略・震盪區間操作",
          scenario: `綜合 ${composite.score >= 0 ? "+" : "−"}${Math.abs(composite.score)}（震盪），區間 ${support.label} ${warFmt(support.price)} ～ ${resistance.label} ${warFmt(resistance.price)}，邊緣操作、中段不做。`,
          triggerLabel: `${support.label} 區間下緣`,
          triggerPrice: support.price,
          triggerTxPrice: support.txPrice,
          action: `近 ${warFmt(support.price)} 買進 1 口、近 ${warFmt(resistance.price)} 賣出；或近上緣做空 1 口、近下緣回補`,
          contracts: 1,
          stopPrice: round2(support.price - buffer),
          targetPrice: resistance.price,
          invalidation: `15 分鐘收盤突破區間任一邊緣 ${buffer} 點以上，區間劇本失效，改看備用策略。`,
        },
        {
          key: "backup",
          title: "備用策略・區間突破順勢",
          scenario: `15 分鐘收盤站上 ${warFmt(resistance.price + buffer)} 改做多（目標 ${secondAbove ? `${secondAbove.label} ${warFmt(secondAbove.price)}` : "上方下一關鍵價"}）；跌破 ${warFmt(support.price - buffer)} 改做空（目標 ${secondBelow ? `${secondBelow.label} ${warFmt(secondBelow.price)}` : "下方下一關鍵價"}）；未突破前不預判方向。下方目標欄為上破目標。`,
          triggerLabel: "區間邊緣突破",
          triggerPrice: resistance.price,
          triggerTxPrice: resistance.txPrice,
          action: "突破方向做 1 口（上破做多、下破做空）",
          contracts: 1,
          stopPrice: resistance.price,
          targetPrice: secondAbove?.price ?? null,
          invalidation: "突破後 5 分鐘收盤回到區間內，突破單出場。",
        },
        {
          key: "add",
          title: "加碼策略・突破確認後加 1 口",
          scenario: "備用突破單進場後，15 分鐘趨勢與突破同向、且回測邊緣不破時才加碼；區間內不加碼。",
          triggerLabel: "突破邊緣回測不破",
          triggerPrice: resistance.price,
          triggerTxPrice: resistance.txPrice,
          action: "加碼 1 口（總計 2 口），停損移到突破邊緣",
          contracts: 1,
          stopPrice: resistance.price,
          targetPrice: secondAbove?.price ?? null,
          invalidation: "價格回到區間中段，全部出場回到區間劇本。",
        },
      );
    }
  }
  const primaryPlan = plans[0] ?? null;
  const primaryRisk =
    primaryPlan?.triggerPrice != null && primaryPlan.stopPrice != null && primaryPlan.contracts != null
      ? Math.abs(primaryPlan.stopPrice - primaryPlan.triggerPrice) * 200 * primaryPlan.contracts
      : null;
  const strategy: WarRoomOut["strategy"] = {
    ok: plans.length === 3,
    error:
      plans.length === 3
        ? null
        : !composite
          ? "綜合方向資料不足，策略不憑空編劇本；先看三維評分的缺因"
          : !radar.ok
            ? (radar.error ?? "關鍵價位雷達資料不足，策略不憑空編價位")
            : "現價上方或下方缺少關鍵價位（壓力或支撐未取得），策略不憑空編價位",
    bias,
    biasLabel:
      bias === "long" ? "做多" : bias === "short" ? "做空" : bias === "range" ? "震盪區間" : "資料不足",
    rationale: composite
      ? `綜合方向 ${composite.score >= 0 ? "+" : "−"}${Math.abs(composite.score)}（${composite.bandLabel}、一致性${composite.consistencyLabel}）決定主方向；關鍵價位雷達現價 ${warFmt(referencePrice)}，上方最近 ${nearestAbove ? `${nearestAbove.label} ${warFmt(nearestAbove.price)}` : "無"}、下方最近 ${nearestBelow ? `${nearestBelow.label} ${warFmt(nearestBelow.price)}` : "無"}；策略採用壓力 ${resistance ? `${resistance.label} ${warFmt(resistance.price)}` : "無"}、支撐 ${support ? `${support.label} ${warFmt(support.price)}` : "無"}（R1/S1 優先）；15 分鐘趨勢${trend15.label}、5 分鐘訊號${signal5.label}。口數規則：|綜合| ≥60 起手 2 口、20–59 起手 1 口、震盪區間 1 口，加碼一律 +1 口。`
      : "綜合方向未取得，無法決定主方向。",
    plans,
    riskNote: `口數以大台 TX 為基準（每點 NT$200${primaryRisk != null ? `；主要策略停損距離約 ${warFmt(Math.abs((primaryPlan?.stopPrice ?? 0) - (primaryPlan?.triggerPrice ?? 0)))} 點 × ${primaryPlan?.contracts} 口，最大虧損約 NT$${warFmt(primaryRisk)}，未計手續費與滑價` : ""}）。保證金依期交所與券商公告，本頁不估算；資金較小可等比例縮放，或改小台 MTX（每點 NT$50，同口數風險約四分之一）。停損緩衝 ${buffer} 點（max(30, 現價 0.1%)）。買賣最終由你決定。`,
    validationNote:
      "新判斷先回放驗證、未過門檻不上線：本頁劇本與策略是既有訊號（綜合方向＋關鍵價位＋15/5 分鐘規則）的規則彙整，尚未完成回放驗證門檻確認前，視為待驗證劇本對照，不要當成已驗證策略直接照單；驗證通過後才算正式上線判斷。",
  };

  return {
    ok: true,
    message: panel.ok
      ? "台指期作戰室彙整完成"
      : "台指期面板資料未取得，三維評分照常彙整",
    generatedAt: new Date().toISOString(),
    panel,
    dimensions,
    composite,
    radar,
    intraday,
    strategy,
  };
}

// ---------------------------------------------------------------------------
// 市場頁「大盤」組 (added 2026-12-21, user request after comparing with
// 存股 App max's 市場 page): 加權分時主圖 + 大盤 W/M 型態回放驗證.
//
// 分時主圖 plots minute closes against the previous close — red
// above the baseline, green below, intraday high/low tags, time
// axis, blue per-minute traded-value bars underneath. Today's
// session comes from TWSE MIS (user request 2026-12-21 「量柱也接
// MIS」): the MIS chart endpoint
// getChartOhlcStatis.jsp?ch=t00.tw&ex=tse returns one row per minute
// (frequency=1; ts = the minute's END time, first row 09:01 covering
// the opening auction) with the minute's index close `c` and traded
// VALUE `s` in NT$ millions — verified live 2026-12-21 09:09
// Taipei: rows 09:01–09:10, sum(s) = 109,273 （百萬元） vs
// staticObj.tz cumulative traded value NT$109,839,899,370 (ratio
// 0.995, the gap is update lag), and c at 09:06 equals the
// getStockInfo t00 z at 09:06:00; staticObj.tv/tr are cumulative
// lots/trades matching the t00 m/r fields. Price and bars from the
// same MIS payload always align; open/high/low/prevClose/latest
// come from the MIS t00 quote. Yahoo ^TWII 1-minute bars
// (loadChannelIntraday) are only the non-trading-hours fallback —
// they lag badly intraday (still on the previous session at 09:17
// on 2026-12-21), so they can never pair with today's MIS bars.
// On weekends / holidays MIS returns "Information Data Not Found"
// and the card shows the last session's Yahoo price line with the
// reason stated, never bars from a different day and never Yahoo
// ^TWII volume as a substitute. The baseline is the MIS 昨收， else
// the later-dated of the OFFICIAL previous close from TWSE FMTQIK
// (fetchIndexHistory) and the prior session's last Yahoo minute
// close (same date: FMTQIK), labelled — a truncated FMTQIK table
// must not supply an older session's close as the 昨收.
// Failure states the cause.
//
// W/M 回放驗證 — a new judgment, so per the user's standing rule it is
// replay-validated first and only goes live as a 型態卡 if it passes a
// pre-registered gate (below). 口徑 (fixed before looking at results,
// disclosed on the page):
//   - Data: TWSE MI_5MINS_HIST daily OHLC 1999→ via the durable
//     index_history cache (fetchIndexOhlcHistory), month coverage
//     >= 95% required, same gate as the mantra backtest.
//   - Pivots: Dow zigzag on CLOSES at the 次級趨勢 threshold 3.5%
//     (zigzagPivots — the same close-pivot convention as the 道氏
//     tool; intraday highs/lows are NOT used, so a spike that does
//     not hold to the close never forms a pivot).
//   - Geometry from the pattern scanner's double_bottom
//     (engine.ts scanPatterns), mirrored for double_top (M 頭， which
//     the scanner does not have): two pivot lows (highs) within 3%
//     of each other, >= 10 sessions apart, intervening peak (trough)
//     at least 5% above the higher low (below the lower high) — that
//     intervening extreme is the neckline （頸線）.
//   - 雛形出現 (signal) date: the day the second pivot is CONFIRMED
//     by a 3.5% counter-move in closes — the first day the pattern
//     was actually knowable, no lookahead. Entry reference = that
//     day's close. Same-kind signals < 20 sessions apart are deduped
//     (first kept) so one formation is not counted twice.
//   - 確認 / 失效 race over the next 60 sessions: W confirms on a
//     close above the neckline, invalidates on a close below the
//     lower of the two lows (M mirrors). Neither within 60 = 未定.
//   - Forward returns 20/60/120 sessions from the signal close,
//     reported as a distribution (n / mean / median / p25 / p75 /
//     direction win rate / worst) against the unconditional all-days
//     baseline for the same horizon.
//   - 上線門檻 (pre-registered): per direction, signals with a
//     60-session forward return n >= 20, 60-session median in the
//     pattern direction AND better than the baseline median, and
//     direction win rate >= 55%. A direction that fails gets no
//     live 型態判讀； the validation numbers still show.
//   - 櫃買指數： no long historical series is wired in this Space, so
//     W/M is 加權 only — stated on the page, not silently omitted.
// Read-only apart from the index_history cache fill.
// ---------------------------------------------------------------------------

export const taiexIntradayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  /** Session date of the plotted minutes (Asia/Taipei). */
  date: z.string().nullable(),
  isToday: z.boolean(),
  fetchedAt: z.string(),
  /** Which source the price line came from, for the page label:
   *  MIS for today's session, Yahoo for the last-session fallback. */
  priceSource: z.string(),
  prevClose: z.number().nullable(),
  /** Which source the baseline came from, for the page label. */
  prevCloseSource: z.string().nullable(),
  latest: z.number().nullable(),
  latestTime: z.string().nullable(),
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  highTime: z.string().nullable(),
  low: z.number().nullable(),
  lowTime: z.string().nullable(),
  points: z.array(
    z.object({
      time: z.string(),
      minutes: z.number(),
      price: z.number(),
    }),
  ),
  /** Per-minute traded value bars from TWSE MIS (blue bars under the
   *  price line). `minutes` is the minute's END time (541 = the
   *  09:00–09:01 opening minute); `valueYi` is NT$ 億 for that
   *  minute; `partial` marks the still-forming current minute.
   *  Empty when MIS has no data for the plotted session — see
   *  volumeMessage. */
  volumeBars: z.array(
    z.object({
      time: z.string(),
      minutes: z.number(),
      valueYi: z.number(),
      partial: z.boolean(),
    }),
  ),
  /** Session date the MIS volume payload belongs to (may differ
   *  from `date` when bars are withheld for misalignment). */
  volumeDate: z.string().nullable(),
  /** Cumulative traded value so far, NT$ 億 (MIS staticObj.tz);
   *  null when bars are withheld. */
  volumeTotalYi: z.number().nullable(),
  /** Volume status / missing-cause explanation for the card. */
  volumeMessage: z.string(),
});

export type TaiexIntradayOut = z.infer<typeof taiexIntradayResponse>;

let taiexIntradayCache: { at: number; value: TaiexIntradayOut } | null =
  null;

// MIS index intraday from the TWSE MIS chart endpoint (same MIS
// family as the live quotes; free, no key, userDelay 15 s — our
// 60 s payload cache stays well inside that). Each row carries the
// minute's index close `c` and traded value `s` (NT$ millions,
// verified against staticObj.tz cumulative value — see the section
// header); rows are labelled by the minute's END time (ts 090100 =
// 09:00–09:01 including the opening auction, the forming minute
// appears with partial c/s). The endpoint is slow and flaky under
// load (observed 2026-12-21: 2.5–20 s latency, occasional 502 /
// empty / timeout), so: Referer header matching the MIS chart
// page, 25 s timeout, one retry only on a fast HTTP error (a
// timeout already burned the budget), and a last-good copy of
// today's payload served — labelled as cache — when a later fetch
// fails, so the chart does not flap between MIS and the Yahoo
// fallback minute to minute. Never throws.
type MisTaiexIntraday = {
  date: string | null;
  points: TaiexIntradayOut["points"];
  bars: TaiexIntradayOut["volumeBars"];
  totalYi: number | null;
  message: string;
};

let misTaiexLastGood: (MisTaiexIntraday & { at: number }) | null = null;

async function fetchMisTaiexIntraday(): Promise<MisTaiexIntraday> {
  // Durable store (2026-12-23 入庫）: MIS minute points + value bars
  // accumulate under t00 / mis_chart. A final session, or one
  // fetched inside the 60 s window, serves from the DB without
  // downloading; the MIS endpoint returns the whole day, so a due
  // recheck downloads that day once and upserts the new minutes.
  const storedMis = async (): Promise<
    (MisTaiexIntraday & { at: number; final: boolean }) | null
  > => {
    const date = await latestIntradaySessionDate("t00", "mis_chart");
    if (!date) return null;
    const session = await loadIntradaySession("t00", "mis_chart", date);
    if (!session || session.points.length < 2) return null;
    const meta = dlParse<{ totalYi: number | null; message: string }>(
      await dlGet(`mis-taiex:${date}`),
    );
    const hm = (minute: number) =>
      `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    const now = taipeiNowParts();
    return {
      date,
      points: session.points
        .filter((pt) => pt.price != null)
        .map((pt) => ({
          time: hm(pt.minute),
          minutes: pt.minute,
          price: pt.price ?? 0,
        })),
      bars: session.points
        .filter((pt) => pt.value != null)
        .map((pt) => ({
          time: hm(pt.minute),
          minutes: pt.minute,
          valueYi: pt.value ?? 0,
          partial: date === now.today && pt.minute > now.minutes,
        })),
      totalYi: meta?.totalYi ?? null,
      message: meta?.message ?? "量柱：證交所 MIS 每分鐘成交金額（億元）",
      at: session.fetchedAt,
      final: session.final,
    };
  };
  const preStored = await storedMis();
  if (preStored) {
    const now = taipeiNowParts();
    const sessionMayHaveAdvanced =
      preStored.date != null &&
      preStored.date < now.today &&
      now.dow >= 1 &&
      now.dow <= 5 &&
      now.minutes >= 9 * 60;
    if (
      (preStored.final && !sessionMayHaveAdvanced) ||
      Date.now() - preStored.at < INTRADAY_CACHE_MS
    ) {
      const { at: _at, final: _final, ...rest } = preStored;
      return rest;
    }
  }
  const staleOrEmpty = (
    message: string,
    date: string | null = null,
  ): MisTaiexIntraday => {
    const good =
      misTaiexLastGood ??
      (preStored && preStored.date === taipeiNowParts().today
        ? preStored
        : null);
    if (good && good.date === taipeiNowParts().today && good.points.length >= 2) {
      const at = new Date(good.at).toLocaleTimeString("zh-TW", {
        timeZone: "Asia/Taipei",
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
      });
      return {
        date: good.date,
        points: good.points,
        bars: good.bars,
        totalYi: good.totalYi,
        message: `證交所 MIS 本次未回應（${message}），價格線與量柱為 ${at} 快取，稍後自動更新。`,
      };
    }
    return { date, points: [], bars: [], totalYi: null, message };
  };
  type MisChartPayload = {
    rtmessage?: string;
    lastDatetime?: string;
    staticObj?: { key?: string; tz?: string };
    ohlcArray?: Array<{ ts?: string; c?: string; s?: string }>;
  };
  let data: MisChartPayload | null = null;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2 && data == null; attempt++) {
    try {
      data = (await fetchJson(
        `https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ch=t00.tw&ex=tse&_=${Date.now()}`,
        25000,
        { Referer: "https://mis.twse.com.tw/stock/fibest.jsp?stock=t00" },
      )) as MisChartPayload;
    } catch (err) {
      lastErr = err;
      const text = err instanceof Error ? err.message : String(err);
      // Retry once on a fast HTTP error (502 etc.); a timeout has
      // already spent 25 s, so fall back instead of doubling it.
      if (attempt === 0 && /^HTTP \d+/.test(text)) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      } else {
        break;
      }
    }
  }
  if (data == null) {
    return staleOrEmpty(
      `證交所 MIS 分時資料抓取失敗（${lastErr instanceof Error ? lastErr.message : String(lastErr)}），量柱未畫。`,
    );
  }
  const rawDate =
    /(\d{8})$/.exec(data.staticObj?.key ?? "")?.[1] ??
    (/^\d{8}/.test(data.lastDatetime ?? "")
      ? (data.lastDatetime ?? "").slice(0, 8)
      : null);
  const date = rawDate
    ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
    : null;
  const rows = data.ohlcArray ?? [];
  if (rows.length === 0) {
    return staleOrEmpty(
      `證交所 MIS 分時資料本次未回傳（${data.rtmessage ?? "無資料"}；非交易時段 MIS 不提供分時），量柱未畫，不以其他量冒充。`,
      date,
    );
  }
  const now = taipeiNowParts();
  const pointsByMinute = new Map<number, TaiexIntradayOut["points"][number]>();
  const barsByMinute = new Map<number, TaiexIntradayOut["volumeBars"][number]>();
  for (const row of rows) {
    const ts = /^(\d{2})(\d{2})\d{2}$/.exec(row.ts ?? "");
    if (!ts) continue;
    const minutes = Number(ts[1]) * 60 + Number(ts[2]);
    // End-labelled minutes of the cash session: 09:01 (opening)
    // through 13:31 (closing auction minute, if MIS emits it).
    if (minutes < 541 || minutes > 811) continue;
    const close = parseTwsePrice(row.c);
    if (close != null) {
      pointsByMinute.set(minutes, {
        time: `${ts[1]}:${ts[2]}`,
        minutes,
        price: round2(close),
      });
    }
    const valueMillion = parseNum(row.s);
    if (valueMillion != null && valueMillion >= 0) {
      barsByMinute.set(minutes, {
        time: `${ts[1]}:${ts[2]}`,
        minutes,
        valueYi: round2(valueMillion / 100),
        partial: date === now.today && minutes > now.minutes,
      });
    }
  }
  const points = [...pointsByMinute.values()].sort(
    (a, b) => a.minutes - b.minutes,
  );
  let bars = [...barsByMinute.values()].sort((a, b) => a.minutes - b.minutes);
  const totalYuan = parseNum(data.staticObj?.tz);
  const totalYi =
    totalYuan != null && totalYuan > 0 ? round2(totalYuan / 1e8) : null;
  let message = "量柱：證交所 MIS 每分鐘成交金額（億元）";
  if (bars.length === 0 || !bars.some((b) => b.valueYi > 0)) {
    bars = [];
    message = "證交所 MIS 每分鐘成交金額尚無成交（可能尚未開盤），量柱未畫。";
  } else if (totalYi != null) {
    // 口徑 guard: the bars must roughly add up to MIS's own
    // cumulative traded value (observed ratio 0.96–0.995 intraday,
    // the gap is update lag). A gross mismatch means the field
    // semantics changed — withhold the bars (price points stay)
    // rather than draw a wrong scale.
    const sumYi = bars.reduce((sum, b) => sum + b.valueYi, 0);
    if (sumYi < totalYi * 0.5 || sumYi > totalYi * 1.1) {
      bars = [];
      message = `證交所 MIS 每分鐘成交金額加總（${Math.round(sumYi)} 億元）與 MIS 累計成交金額（${Math.round(totalYi)} 億元）核對不符，量柱暫不畫，以免口徑錯誤。`;
    }
  }
  const result: MisTaiexIntraday = {
    date,
    points,
    bars,
    totalYi: bars.length > 0 ? totalYi : null,
    message,
  };
  if (date === now.today && points.length >= 2) {
    misTaiexLastGood = { ...result, at: Date.now() };
  }
  if (date && points.length >= 2) {
    const lastMinute = points[points.length - 1]?.minutes ?? 0;
    const final =
      date < now.today ||
      (date === now.today && now.minutes >= 13 * 60 + 35 && lastMinute >= 810);
    const byMinute = new Map<number, IntradayPointRow>();
    for (const pt of points) {
      byMinute.set(pt.minutes, {
        minute: pt.minutes,
        price: pt.price,
        volume: null,
        value: null,
        open: null,
        high: null,
        low: null,
        close: pt.price,
      });
    }
    for (const bar of bars) {
      const row = byMinute.get(bar.minutes) ?? {
        minute: bar.minutes,
        price: null,
        volume: null,
        value: null,
        open: null,
        high: null,
        low: null,
        close: null,
      };
      row.value = bar.valueYi;
      byMinute.set(bar.minutes, row);
    }
    await storeIntradaySession(
      "t00",
      "mis_chart",
      date,
      null,
      final,
      [...byMinute.values()],
    );
    await dlPut(
      `mis-taiex:${date}`,
      "intraday_points",
      { totalYi: result.totalYi, message: result.message },
      "證交所 MIS 分時",
      date,
      final ? null : INTRADAY_CACHE_MS,
    );
  }
  return result;
}

// Live t00 snapshot from the regular MIS quote endpoint (the same
// one the quote refresh uses): open / intraday high / low /
// previous close / latest for the MIS-first path, whose chart rows
// carry minute closes only. Null on any failure — the caller falls
// back to minute-close extremes and the FMTQIK baseline.
async function fetchMisTaiexQuote(): Promise<{
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  latest: number | null;
  time: string | null;
} | null> {
  // Shared quote store first: the t00 row 今日頁/AI磁磚 read
  // (quote_snapshots + 昨收基準校驗）, so 市場頁分時 and 今日頁 can
  // never show different index quotes. Direct MIS only when the
  // stored row is missing or not today's session.
  const ctx = storeCtx();
  if (ctx) {
    try {
      const stored = (await latestQuoteBySymbol(ctx)).get("t00");
      if (stored && stored.tradeDate === taipeiNowParts().today) {
        return {
          date: stored.tradeDate,
          open: stored.open,
          high: stored.high,
          low: stored.low,
          prevClose: stored.prevClose,
          latest: stored.latest,
          time: stored.tradeTime ? stored.tradeTime.slice(0, 5) : null,
        };
      }
    } catch {
      // Fall through to the direct MIS read.
    }
  }
  try {
    const { value: data } = await cachedDownload(
      "mis-taiex-quote:latest",
      "mis_quote",
      "證交所 MIS",
      INTRADAY_CACHE_MS,
      async () =>
        (await fetchJson(
          "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=tse_t00.tw&json=1&delay=0",
          15000,
        )) as { msgArray?: Array<Record<string, string>> },
    );
    const item = (data.msgArray ?? []).find((m) => m.c === "t00");
    const rawDate = item?.d ?? "";
    if (!item || !/^\d{8}$/.test(rawDate)) return null;
    return {
      date: `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`,
      open: parseTwsePrice(item.o),
      high: parseTwsePrice(item.h),
      low: parseTwsePrice(item.l),
      prevClose: parseTwsePrice(item.y),
      latest: parseTwsePrice(item.z),
      time: /^\d{2}:\d{2}/.test(item.t ?? "") ? (item.t ?? "").slice(0, 5) : null,
    };
  } catch {
    return null;
  }
}

export async function loadTaiexIntraday(): Promise<TaiexIntradayOut> {
  if (
    taiexIntradayCache &&
    Date.now() - taiexIntradayCache.at < INTRADAY_CACHE_MS
  ) {
    return taiexIntradayCache.value;
  }
  const fetchedAt = new Date().toISOString();
  const fail = (message: string): TaiexIntradayOut => ({
    ok: false,
    message,
    date: null,
    isToday: false,
    fetchedAt,
    priceSource: "",
    prevClose: null,
    prevCloseSource: null,
    latest: null,
    latestTime: null,
    change: null,
    changePct: null,
    open: null,
    high: null,
    highTime: null,
    low: null,
    lowTime: null,
    points: [],
    volumeBars: [],
    volumeDate: null,
    volumeTotalYi: null,
    volumeMessage: "分時價格未載入，MIS 量柱未一併顯示。",
  });
  const hm = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  // MIS first, sequentially: the chart endpoint is flaky under
  // concurrent load, and on the MIS path Yahoo is not needed at
  // all (fetched lazily only for the baseline fallback / the
  // non-trading-hours path).
  const mis = await fetchMisTaiexIntraday();
  let channelCache: ChannelIntradayOut | null = null;
  const getChannel = async (): Promise<ChannelIntradayOut> =>
    channelCache ?? (channelCache = await loadChannelIntraday());
  // Baseline fallbacks shared by both paths: official previous
  // close from FMTQIK first, then the Yahoo prior session's last
  // minute close, each labelled.
  const resolvePrevClose = async (
    sessionDate: string,
  ): Promise<{ prevClose: number | null; prevCloseSource: string | null }> => {
    let fmtqik: { date: string; close: number } | null = null;
    try {
      const history = await fetchIndexHistory(2);
      const prior = [...history].reverse().find((d) => d.date < sessionDate);
      if (prior && prior.close > 0) {
        fmtqik = { date: prior.date, close: round2(prior.close) };
      }
    } catch {
      // Fall through to the Yahoo candidate below.
    }
    const channel = await getChannel();
    const priorBars = channel.bars.filter((b) => b.date < sessionDate);
    const priorLast = priorBars[priorBars.length - 1];
    // 昨收基準校驗：take the candidate from the LATER session date.
    // A truncated FMTQIK table can end sessions before Yahoo's
    // prior bars; its close is then not the 昨收 and using it
    // misstates the change (same family as the 2026-12-23 quote
    // incident). Same date: the official FMTQIK close wins.
    if (fmtqik && (!priorLast || fmtqik.date >= priorLast.date)) {
      return {
        prevClose: fmtqik.close,
        prevCloseSource: `證交所 FMTQIK ${fmtqik.date} 收盤`,
      };
    }
    if (priorLast) {
      return {
        prevClose: priorLast.close,
        prevCloseSource: `Yahoo ^TWII ${priorLast.date} 最後一根分鐘收盤（證交所昨收未取得或落後於 Yahoo 前一交易日時備援）`,
      };
    }
    if (fmtqik) {
      return {
        prevClose: fmtqik.close,
        prevCloseSource: `證交所 FMTQIK ${fmtqik.date} 收盤`,
      };
    }
    return { prevClose: null, prevCloseSource: null };
  };

  // MIS-first path: today's session from MIS itself, price points
  // and value bars from the same payload so they always align.
  // (Yahoo ^TWII 1-minute bars lag badly intraday — still on the
  // previous session at 09:17 on 2026-12-21 — so Yahoo alone can
  // never pair with today's MIS bars during trading hours.)
  const today = taipeiNowParts().today;
  if (mis.date === today && mis.points.length >= 2) {
    const misQuote = await fetchMisTaiexQuote();
    const quote = misQuote?.date === today ? misQuote : null;
    let prevClose = quote?.prevClose ?? null;
    let prevCloseSource =
      prevClose != null ? "證交所 MIS 昨收" : null;
    if (prevClose == null) {
      ({ prevClose, prevCloseSource } = await resolvePrevClose(today));
    }
    const firstPoint = mis.points[0];
    let minuteHigh = firstPoint;
    let minuteLow = firstPoint;
    for (const p of mis.points) {
      if (minuteHigh && p.price > minuteHigh.price) minuteHigh = p;
      if (minuteLow && p.price < minuteLow.price) minuteLow = p;
    }
    const lastPoint = mis.points[mis.points.length - 1];
    const latest = quote?.latest ?? lastPoint?.price ?? null;
    const value: TaiexIntradayOut = {
      ok: true,
      message: "加權分時資料已載入（證交所 MIS）",
      date: today,
      isToday: true,
      fetchedAt,
      priceSource: "證交所 MIS 分時（每分鐘指數收盤）",
      prevClose,
      prevCloseSource,
      latest,
      latestTime: quote?.time ?? lastPoint?.time ?? null,
      change:
        latest != null && prevClose != null
          ? round2(latest - prevClose)
          : null,
      changePct:
        latest != null && prevClose != null && prevClose > 0
          ? round2(((latest - prevClose) / prevClose) * 100)
          : null,
      open: quote?.open ?? null,
      // True intraday extremes from the MIS quote when available
      // (their minute is not reported, so no time is claimed; the
      // chart tag sits at the extreme minute-close); otherwise the
      // minute-close extremes with their minutes.
      high: quote?.high ?? minuteHigh?.price ?? null,
      highTime: quote?.high != null ? null : (minuteHigh?.time ?? null),
      low: quote?.low ?? minuteLow?.price ?? null,
      lowTime: quote?.low != null ? null : (minuteLow?.time ?? null),
      points: mis.points,
      volumeBars: mis.bars,
      volumeDate: mis.date,
      volumeTotalYi: mis.totalYi,
      volumeMessage: mis.message,
    };
    taiexIntradayCache = { at: Date.now(), value };
    return value;
  }

  // Yahoo fallback path (non-trading hours / MIS unavailable): the
  // latest session Yahoo has, with MIS bars only when they belong
  // to that same session.
  const channel = await getChannel();
  if (!channel.ok || channel.bars.length === 0) {
    return fail(
      `加權分時資料抓取失敗（Yahoo：${channel.message}；${mis.message}）；不以日線或其他資料冒充盤中走勢，請稍後重新載入。`,
    );
  }
  const date = channel.lastDate;
  if (!date) return fail("加權分時資料無交易日標記，暫時無法繪圖。");
  const bars = channel.bars.filter((b) => b.date === date);
  if (bars.length === 0) return fail("加權分時資料無當日分鐘，暫時無法繪圖。");
  const points = bars.map((b) => ({
    time: hm(b.minutes),
    minutes: b.minutes,
    price: b.close,
  }));
  let highBar = bars[0];
  let lowBar = bars[0];
  for (const b of bars) {
    if (highBar && b.high > highBar.high) highBar = b;
    if (lowBar && b.low < lowBar.low) lowBar = b;
  }
  const latest = bars[bars.length - 1]?.close ?? null;
  const { prevClose, prevCloseSource } = await resolvePrevClose(date);
  const value: TaiexIntradayOut = {
    ok: true,
    message: "加權分時資料已載入",
    date,
    isToday: channel.isToday,
    fetchedAt,
    priceSource: "Yahoo Finance ^TWII 1 分鐘線（延遲行情）",
    prevClose,
    prevCloseSource,
    latest,
    latestTime: points[points.length - 1]?.time ?? null,
    change:
      latest != null && prevClose != null
        ? round2(latest - prevClose)
        : null,
    changePct:
      latest != null && prevClose != null && prevClose > 0
        ? round2(((latest - prevClose) / prevClose) * 100)
        : null,
    open: bars[0]?.open ?? null,
    high: highBar ? highBar.high : null,
    highTime: highBar ? hm(highBar.minutes) : null,
    low: lowBar ? lowBar.low : null,
    lowTime: lowBar ? hm(lowBar.minutes) : null,
    points,
    // MIS bars only when they belong to the plotted session;
    // otherwise withhold them and say which dates disagreed.
    ...(mis.date === date
      ? {
          volumeBars: mis.bars,
          volumeDate: mis.date,
          volumeTotalYi: mis.totalYi,
          volumeMessage: mis.message,
        }
      : {
          volumeBars: [],
          volumeDate: mis.date,
          volumeTotalYi: null,
          volumeMessage:
            mis.bars.length > 0
              ? `證交所 MIS 量柱日期（${mis.date ?? "未知"}）與價格線交易日（${date}）不一致，為避免錯位量柱未畫。`
              : mis.message,
        }),
  };
  taiexIntradayCache = { at: Date.now(), value };
  return value;
}

const WM_ZIGZAG_PCT = 3.5;
const WM_EXTREME_GAP_PCT = 3;
const WM_MIN_SEPARATION = 10;
const WM_NECKLINE_PCT = 5;
const WM_RESOLVE_WINDOW = 60;
const WM_DEDUPE_SESSIONS = 20;
const WM_HORIZONS = [20, 60, 120] as const;
const WM_GATE_MIN_N = 20;
const WM_GATE_MIN_WIN_RATE = 55;

const wmStatsOut = z.object({
  n: z.number(),
  meanPct: z.number().nullable(),
  medianPct: z.number().nullable(),
  p25Pct: z.number().nullable(),
  p75Pct: z.number().nullable(),
  /** Share moving in the pattern direction (W: up, M: down), %. */
  winRatePct: z.number().nullable(),
  /** Most adverse forward return in the sample, %. */
  worstPct: z.number().nullable(),
});

const wmKindOut = z.object({
  kind: z.enum(["W", "M"]),
  signals: z.number(),
  confirmed: z.number(),
  invalidated: z.number(),
  unresolved: z.number(),
  /** Median sessions from signal to confirmation, confirmed only. */
  medianConfirmSessions: z.number().nullable(),
  horizons: z.array(
    z.object({
      sessions: z.number(),
      stats: wmStatsOut,
      baselineMedianPct: z.number().nullable(),
      baselineWinRatePct: z.number().nullable(),
    }),
  ),
  /** Forward 60-session return from the confirmation close. */
  afterConfirm60: wmStatsOut,
  gatePassed: z.boolean(),
  gateReasons: z.array(z.string()),
});

const wmCurrentOut = z.object({
  kind: z.enum(["W", "M"]),
  state: z.enum(["forming", "pending", "confirmed", "invalidated"]),
  extreme1: z.number(),
  extreme1Date: z.string(),
  extreme2: z.number(),
  extreme2Date: z.string(),
  gapPct: z.number(),
  neckline: z.number(),
  necklineDate: z.string(),
  signalDate: z.string().nullable(),
  resolvedDate: z.string().nullable(),
  latestClose: z.number(),
  latestDate: z.string(),
  /** Latest close vs neckline, % (W: negative = still below). */
  distToNecklinePct: z.number(),
  /** Latest close vs invalidation level, %. */
  distToInvalidationPct: z.number(),
});

export const taiexWmReplayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  /** History actually replayed. */
  fromDate: z.string().nullable(),
  toDate: z.string().nullable(),
  sessions: z.number(),
  monthsLoaded: z.number(),
  monthsRequested: z.number(),
  kinds: z.array(wmKindOut),
  current: wmCurrentOut.nullable(),
  /** Most recent signals, newest first, for auditability. */
  recentSignals: z.array(
    z.object({
      kind: z.enum(["W", "M"]),
      signalDate: z.string(),
      extreme1Date: z.string(),
      extreme1: z.number(),
      extreme2Date: z.string(),
      extreme2: z.number(),
      neckline: z.number(),
      outcome: z.enum(["confirmed", "invalidated", "unresolved"]),
      resolvedDate: z.string().nullable(),
      fwd60Pct: z.number().nullable(),
    }),
  ),
  /** Daily closes + pivots for the 型態卡 chart (last ~160 sessions). */
  chart: z.array(z.object({ date: z.string(), close: z.number() })),
  chartPivots: z.array(dowPivotOut),
  fetchedAt: z.string(),
});

export type TaiexWmReplayOut = z.infer<typeof taiexWmReplayResponse>;
type WmStats = z.infer<typeof wmStatsOut>;

function wmStats(returnsPct: number[], kind: "W" | "M"): WmStats {
  const n = returnsPct.length;
  if (n === 0) {
    return {
      n: 0,
      meanPct: null,
      medianPct: null,
      p25Pct: null,
      p75Pct: null,
      winRatePct: null,
      worstPct: null,
    };
  }
  const sorted = [...returnsPct].sort((a, b) => a - b);
  const quantile = (q: number) => {
    const pos = (n - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    const a = sorted[lo] ?? 0;
    const b = sorted[hi] ?? a;
    return round2(a + (b - a) * (pos - lo));
  };
  const wins = returnsPct.filter((r) => (kind === "W" ? r > 0 : r < 0)).length;
  return {
    n,
    meanPct: round2(returnsPct.reduce((s, r) => s + r, 0) / n),
    medianPct: quantile(0.5),
    p25Pct: quantile(0.25),
    p75Pct: quantile(0.75),
    winRatePct: round2((wins / n) * 100),
    worstPct: round2(kind === "W" ? (sorted[0] ?? 0) : (sorted[n - 1] ?? 0)),
  };
}

type WmSignal = {
  kind: "W" | "M";
  p1: DowPivot;
  neck: DowPivot;
  p2: DowPivot;
  signalIdx: number;
  outcome: "confirmed" | "invalidated" | "unresolved";
  resolvedIdx: number | null;
};

let taiexWmCache: { key: string; at: number; value: TaiexWmReplayOut } | null =
  null;

export async function loadTaiexWmReplay(ctx: Ctx): Promise<TaiexWmReplayOut> {
  const fetchedAt = new Date().toISOString();
  const fail = (message: string): TaiexWmReplayOut => ({
    ok: false,
    message,
    fromDate: null,
    toDate: null,
    sessions: 0,
    monthsLoaded: 0,
    monthsRequested: 0,
    kinds: [],
    current: null,
    recentSignals: [],
    chart: [],
    chartPivots: [],
    fetchedAt,
  });
  const { days, monthsLoaded, monthsRequested } =
    await fetchIndexOhlcHistory(ctx).catch(() => ({
      days: [] as IndexOhlcDay[],
      monthsLoaded: 0,
      monthsRequested: 0,
    }));
  if (days.length < 500) {
    return fail(
      "加權指數長歷史資料不足（證交所 MI_5MINS_HIST 快取未齊），W/M 回放暫時無法執行，不以短歷史冒充驗證。",
    );
  }
  if (
    monthsRequested > 0 &&
    monthsLoaded / monthsRequested < INDEX_HISTORY_MIN_MONTH_COVERAGE
  ) {
    return {
      ...fail(
        `加權指數歷史月份覆蓋率不足（${monthsLoaded}/${monthsRequested} 個月，門檻 95%），序列有缺口，W/M 回放暫停以免數字失真。`,
      ),
      sessions: days.length,
      monthsLoaded,
      monthsRequested,
    };
  }
  const lastDate = days[days.length - 1]?.date ?? "";
  const cacheKey = `${lastDate}|${days.length}`;
  if (
    taiexWmCache &&
    taiexWmCache.key === cacheKey &&
    Date.now() - taiexWmCache.at < 6 * 60 * 60 * 1000
  ) {
    return taiexWmCache.value;
  }
  const closes = days.map((d) => d.close);
  const n = days.length;
  const pivots = zigzagPivots(days, WM_ZIGZAG_PCT);

  // Extract W (low-high-low) and M (high-low-high) formations from
  // consecutive pivot triples.
  type Formation = {
    kind: "W" | "M";
    p1: DowPivot;
    neck: DowPivot;
    p2: DowPivot;
    signalIdx: number | null;
  };
  const formations: Formation[] = [];
  for (let i = 0; i + 2 < pivots.length; i++) {
    const p1 = pivots[i];
    const neck = pivots[i + 1];
    const p2 = pivots[i + 2];
    if (!p1 || !neck || !p2 || p1.kind !== p2.kind || neck.kind === p1.kind) {
      continue;
    }
    const kind: "W" | "M" = p1.kind === "low" ? "W" : "M";
    if (p2.idx - p1.idx < WM_MIN_SEPARATION) continue;
    const gapPct = (Math.abs(p2.close - p1.close) / p1.close) * 100;
    if (gapPct > WM_EXTREME_GAP_PCT) continue;
    if (kind === "W") {
      if (neck.close < Math.max(p1.close, p2.close) * (1 + WM_NECKLINE_PCT / 100)) {
        continue;
      }
    } else if (
      neck.close >
      Math.min(p1.close, p2.close) * (1 - WM_NECKLINE_PCT / 100)
    ) {
      continue;
    }
    // Signal day: first close confirming the second pivot by a
    // 3.5% counter-move — when the formation became knowable.
    let signalIdx: number | null = null;
    for (let j = p2.idx + 1; j < n; j++) {
      const c = closes[j];
      if (c == null) continue;
      if (
        kind === "W"
          ? c >= p2.close * (1 + WM_ZIGZAG_PCT / 100)
          : c <= p2.close * (1 - WM_ZIGZAG_PCT / 100)
      ) {
        signalIdx = j;
        break;
      }
    }
    formations.push({ kind, p1, neck, p2, signalIdx });
  }

  const resolve = (
    f: Formation,
    fromIdx: number,
  ): { outcome: WmSignal["outcome"]; resolvedIdx: number | null } => {
    const invalidation =
      f.kind === "W"
        ? Math.min(f.p1.close, f.p2.close)
        : Math.max(f.p1.close, f.p2.close);
    const end = Math.min(n - 1, fromIdx + WM_RESOLVE_WINDOW);
    for (let j = fromIdx; j <= end; j++) {
      const c = closes[j];
      if (c == null) continue;
      if (f.kind === "W" ? c > f.neck.close : c < f.neck.close) {
        return { outcome: "confirmed", resolvedIdx: j };
      }
      if (f.kind === "W" ? c < invalidation : c > invalidation) {
        return { outcome: "invalidated", resolvedIdx: j };
      }
    }
    return { outcome: "unresolved", resolvedIdx: null };
  };

  // Historical signals: knowable formations, deduped per kind.
  const signals: WmSignal[] = [];
  const lastSignalIdx: Record<"W" | "M", number> = { W: -Infinity, M: -Infinity };
  for (const f of formations) {
    if (f.signalIdx == null) continue;
    if (f.signalIdx - lastSignalIdx[f.kind] < WM_DEDUPE_SESSIONS) continue;
    lastSignalIdx[f.kind] = f.signalIdx;
    const { outcome, resolvedIdx } = resolve(f, f.signalIdx);
    signals.push({ ...f, signalIdx: f.signalIdx, outcome, resolvedIdx });
  }

  const fwd = (fromIdx: number, horizon: number): number | null => {
    const a = closes[fromIdx];
    const b = closes[fromIdx + horizon];
    if (a == null || b == null || a <= 0) return null;
    return ((b - a) / a) * 100;
  };
  const baselineReturns = (horizon: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i + horizon < n; i++) {
      const r = fwd(i, horizon);
      if (r != null) out.push(r);
    }
    return out;
  };

  const kinds: TaiexWmReplayOut["kinds"] = (["W", "M"] as const).map(
    (kind) => {
      const own = signals.filter((s) => s.kind === kind);
      const horizons = WM_HORIZONS.map((h) => {
        const rets = own
          .map((s) => fwd(s.signalIdx, h))
          .filter((r): r is number => r != null);
        const base = wmStats(baselineReturns(h), kind);
        return {
          sessions: h,
          stats: wmStats(rets, kind),
          baselineMedianPct: base.medianPct,
          baselineWinRatePct: base.winRatePct,
        };
      });
      const confirmLags = own
        .filter((s) => s.outcome === "confirmed" && s.resolvedIdx != null)
        .map((s) => (s.resolvedIdx ?? s.signalIdx) - s.signalIdx)
        .sort((a, b) => a - b);
      const afterConfirm = own
        .filter((s) => s.outcome === "confirmed" && s.resolvedIdx != null)
        .map((s) => fwd(s.resolvedIdx ?? s.signalIdx, 60))
        .filter((r): r is number => r != null);
      const h60 = horizons.find((h) => h.sessions === 60);
      const gateReasons: string[] = [];
      const nOk = (h60?.stats.n ?? 0) >= WM_GATE_MIN_N;
      gateReasons.push(
        `樣本數（60 日前瞻可算）${h60?.stats.n ?? 0}，門檻 ≥${WM_GATE_MIN_N}：${nOk ? "通過" : "未通過"}`,
      );
      const med = h60?.stats.medianPct ?? null;
      const baseMed = h60?.baselineMedianPct ?? null;
      const medOk =
        med != null &&
        baseMed != null &&
        (kind === "W" ? med > 0 && med > baseMed : med < 0 && med < baseMed);
      gateReasons.push(
        `60 日中位報酬 ${med != null ? `${med > 0 ? "+" : ""}${med}%` : "—"}（無條件基準中位 ${baseMed != null ? `${baseMed > 0 ? "+" : ""}${baseMed}%` : "—"}），須方向正確且優於基準：${medOk ? "通過" : "未通過"}`,
      );
      const win = h60?.stats.winRatePct ?? null;
      const winOk = win != null && win >= WM_GATE_MIN_WIN_RATE;
      gateReasons.push(
        `60 日方向勝率 ${win != null ? `${win}%` : "—"}，門檻 ≥${WM_GATE_MIN_WIN_RATE}%：${winOk ? "通過" : "未通過"}`,
      );
      return {
        kind,
        signals: own.length,
        confirmed: own.filter((s) => s.outcome === "confirmed").length,
        invalidated: own.filter((s) => s.outcome === "invalidated").length,
        unresolved: own.filter((s) => s.outcome === "unresolved").length,
        medianConfirmSessions:
          confirmLags.length > 0
            ? (confirmLags[Math.floor((confirmLags.length - 1) / 2)] ?? null)
            : null,
        horizons,
        afterConfirm60: wmStats(afterConfirm, kind),
        gatePassed: nOk && medOk && winOk,
        gateReasons,
      };
    },
  );

  // Current formation: newest triple whose second extreme is recent
  // and which has not resolved long ago. A still-forming second
  // extreme (unconfirmed pivot) is reported as forming; a resolved
  // one only while the resolution is within the last 20 sessions.
  let current: TaiexWmReplayOut["current"] = null;
  const latestClose = closes[n - 1] ?? 0;
  for (let i = formations.length - 1; i >= 0 && !current; i--) {
    const f = formations[i];
    if (!f || f.p2.idx < n - 1 - 120) break;
    let state: z.infer<typeof wmCurrentOut>["state"];
    let resolvedIdx: number | null = null;
    if (f.signalIdx == null) {
      state = "forming";
    } else {
      const r = resolve(f, f.signalIdx);
      if (r.outcome === "unresolved") {
        state = "pending";
      } else if (r.resolvedIdx != null && r.resolvedIdx >= n - 1 - 20) {
        state = r.outcome;
        resolvedIdx = r.resolvedIdx;
      } else {
        continue;
      }
    }
    const invalidation =
      f.kind === "W"
        ? Math.min(f.p1.close, f.p2.close)
        : Math.max(f.p1.close, f.p2.close);
    current = {
      kind: f.kind,
      state,
      extreme1: f.p1.close,
      extreme1Date: f.p1.date,
      extreme2: f.p2.close,
      extreme2Date: f.p2.date,
      gapPct: round2((Math.abs(f.p2.close - f.p1.close) / f.p1.close) * 100),
      neckline: f.neck.close,
      necklineDate: f.neck.date,
      signalDate:
        f.signalIdx != null ? (days[f.signalIdx]?.date ?? null) : null,
      resolvedDate:
        resolvedIdx != null ? (days[resolvedIdx]?.date ?? null) : null,
      latestClose: round2(latestClose),
      latestDate: lastDate,
      distToNecklinePct:
        f.neck.close > 0
          ? round2(((latestClose - f.neck.close) / f.neck.close) * 100)
          : 0,
      distToInvalidationPct:
        invalidation > 0
          ? round2(((latestClose - invalidation) / invalidation) * 100)
          : 0,
    };
  }

  const chartDays = days.slice(-160);
  const chartFrom = chartDays[0]?.date ?? "";
  const value: TaiexWmReplayOut = {
    ok: true,
    message: "W/M 回放驗證完成",
    fromDate: days[0]?.date ?? null,
    toDate: lastDate || null,
    sessions: n,
    monthsLoaded,
    monthsRequested,
    kinds,
    current,
    recentSignals: [...signals]
      .reverse()
      .slice(0, 12)
      .map((s) => ({
        kind: s.kind,
        signalDate: days[s.signalIdx]?.date ?? "",
        extreme1Date: s.p1.date,
        extreme1: s.p1.close,
        extreme2Date: s.p2.date,
        extreme2: s.p2.close,
        neckline: s.neck.close,
        outcome: s.outcome,
        resolvedDate:
          s.resolvedIdx != null ? (days[s.resolvedIdx]?.date ?? null) : null,
        fwd60Pct: (() => {
          const r = fwd(s.signalIdx, 60);
          return r != null ? round2(r) : null;
        })(),
      })),
    chart: chartDays.map((d) => ({ date: d.date, close: round2(d.close) })),
    chartPivots: pivots
      .filter((p) => p.date >= chartFrom)
      .map((p) => ({
        date: p.date,
        close: p.close,
        kind: p.kind,
        confirmed: p.confirmed,
      })),
    fetchedAt,
  };
  taiexWmCache = { key: cacheKey, at: Date.now(), value };
  return value;
}
