import {
  type Ctx,
  z,
} from "./runtime";
import { fetchUsYearBars, fetchYearBars } from "./market-daily-bars";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import { storedSignalStocksIfCurrent } from "./market-signal-sessions";
import {
  round2,
} from "./shared-market-runtime";
import {
  type IntlIndexDay,
  type IntlIndexDef,
  type IntlSessionStatus,
} from "./shared-model-params";
import {
  SIGNAL_MARKET,
  US_WATCH_STOCKS,
  assembleSignalStocks,
  completedUsBars,
  computeSignalLightsFor,
  intlSessionStatus,
  loadSignalRuleState,
  signalLightsCache,
  signalRuleLabel,
  signalRuleStateOutOf,
  type SignalLightStockResult,
  type SignalLightsOut,
  type SignalRuleState,
} from "./shared-international";

// ---------------------------------------------------------------------------
// 今日台股開盤前預估 — a standalone lightweight pre-open indicator
// (added 2026-12-16 at the user's request, mirroring the vote card
// in another app's screenshot the user supplied). Five votes:
// 台指夜盤漲跌計 2 票 (權重加倍), 納斯達克 / 道瓊 / VIX 各計 1 票.
// 夜盤 / 納斯達克 / 道瓊上漲為偏多票、下跌為偏空票; VIX 上升為
// 偏空票 (恐慌升溫), 下降為偏多票. 偏多票多 = 偏多，開盤偏向開高;
// 偏空票多 = 偏空，開盤偏向開低; 票數相同 (含平盤不計票) =
// 中性. Any factor that cannot be fetched is named as missing and
// NO conclusion is drawn from the remaining factors. Sources are
// the ones already on the page: 台指夜盤 via fetchTxPanel (the
// 作戰室即時面板 leg — Yahoo Taiwan WTX& live night quote
// primary since 2026-12-22, TAIFEX MIS backup,
// DailyMarketReportFut 盤後 row as settled fallback, change vs
// the previous trading day's settlement; a stale night quote
// votes 無訊號 with the reason stated), 納斯達克 / 道瓊 /
// VIX from the Yahoo Finance daily bars behind getUsMarket.
// Deliberately independent: this never feeds 方法1–8 signals, the
// 21:30 初估 / 07:30 定案 locks, or any stored row — read-only,
// computed on each call (the intl leg keeps its 10-minute cache
// unless the 更新預估 button forces a refetch).
// ---------------------------------------------------------------------------

const preOpenFactorOut = z.object({
  key: z.enum(["txNight", "nasdaq", "dow", "vix"]),
  label: z.string(),
  // Votes this factor carries (台指夜盤 2, the rest 1).
  weight: z.number(),
  // 夜盤最後成交 / 指數收盤; null when the factor is missing.
  value: z.number().nullable(),
  valueLabel: z.string(),
  date: z.string().nullable(),
  changePct: z.number().nullable(),
  // bull = 偏多票, bear = 偏空票, flat = 平盤不計票,
  // null = factor missing (see missingReason).
  vote: z.enum(["bull", "bear", "flat"]).nullable(),
  missingReason: z.string().nullable(),
  source: z.string(),
  // Session interval / freshness line (台指夜盤: the actual night
  // interval + freshness judgement shared with the 作戰室 panel).
  detail: z.string().nullable(),
});

export const preOpenEstimateResponse = z.object({
  // True only when all four factors were fetched and a conclusion
  // (偏多 / 偏空 / 中性) was drawn.
  ok: z.boolean(),
  conclusion: z.enum(["bull", "bear", "neutral"]).nullable(),
  conclusionLabel: z.string(),
  bullVotes: z.number(),
  bearVotes: z.number(),
  totalVotes: z.number(),
  factors: z.array(preOpenFactorOut),
  missingFactors: z.array(z.string()),
  updatedAt: z.string(),
  // The shared market snapshot this vote read (same copy as
  // 作戰室/方法1/日報）.
  snapshotAt: z.string(),
});

export type PreOpenEstimateOut = z.infer<typeof preOpenEstimateResponse>;
type PreOpenFactor = z.infer<typeof preOpenFactorOut>;

function preOpenVote(
  changePct: number | null,
  inverse: boolean,
): PreOpenFactor["vote"] {
  if (changePct == null) return null;
  if (changePct === 0) return "flat";
  const up = changePct > 0;
  return up !== inverse ? "bull" : "bear";
}

export async function computePreOpenEstimate(
  force: boolean,
): Promise<PreOpenEstimateOut> {
  // One shared market snapshot: the night leg is the 作戰室 panel's
  // leg and the intl legs are the 國際指數 card's, by construction.
  // force （更新預估） rebuilds the snapshot (intl tail + live night
  // forced) and every other module then reads that same copy.
  const market = await loadSharedMarketSnapshot({ force });
  const intl = market.intl;
  const factors: PreOpenFactor[] = [];

  // 台指夜盤 (2 votes). A stale or unpaired night quote votes
  // 無訊號 (vote null + stated reason) instead of voting on an old
  // session — the single nightUsable gate every scorer shares.
  const night = market.tx.night;
  const nightPct =
    night?.changePct != null ? round2(night.changePct) : null;
  factors.push({
    key: "txNight",
    label: "台指夜盤",
    weight: 2,
    value: night?.last ?? null,
    valueLabel: "夜盤最後成交",
    date: night?.endDate ?? market.tx.reportDate ?? null,
    changePct: nightPct,
    vote: market.tx.nightUsable ? preOpenVote(nightPct, false) : null,
    missingReason: market.tx.nightUsable
      ? null
      : `無訊號：${market.tx.nightNote ?? "夜盤資料過期／尚未更新"}`,
    source: night
      ? `${night.source}（較前一交易日日盤結算）`
      : "夜盤行情（Yahoo 台灣站／期交所，較前一交易日日盤結算）",
    detail: night
      ? `${night.freshnessNote}${night.fallbackNote ? `；${night.fallbackNote}` : ""}`
      : market.tx.nightNote,
  });

  // 納斯達克 / 道瓊 / VIX (1 vote each) — Yahoo daily bars, the
  // same fetch behind the 國際指數 card. VIX votes inversely.
  const intlFactors: Array<{
    key: PreOpenFactor["key"];
    intlKey: string;
    label: string;
    inverse: boolean;
  }> = [
    { key: "nasdaq", intlKey: "ixic", label: "納斯達克", inverse: false },
    { key: "dow", intlKey: "dji", label: "道瓊", inverse: false },
    { key: "vix", intlKey: "vix", label: "VIX", inverse: true },
  ];
  for (const f of intlFactors) {
    const data = intl.find((d) => d.def.key === f.intlKey);
    const day = data?.days[data.days.length - 1] ?? null;
    factors.push({
      key: f.key,
      label: f.label,
      weight: 1,
      value: day?.close ?? null,
      valueLabel: "收盤",
      date: day?.date ?? null,
      changePct: day?.changePct ?? null,
      vote: preOpenVote(day?.changePct ?? null, f.inverse),
      missingReason: day
        ? null
        : `Yahoo Finance 未回傳${f.label}日線`,
      source: "Yahoo Finance 日線",
      detail: null,
    });
  }

  const missingFactors = factors
    .filter((f) => f.vote == null)
    .map((f) => f.label);
  const bullVotes = factors
    .filter((f) => f.vote === "bull")
    .reduce((sum, f) => sum + f.weight, 0);
  const bearVotes = factors
    .filter((f) => f.vote === "bear")
    .reduce((sum, f) => sum + f.weight, 0);
  // A missing factor means no conclusion — never vote with a
  // partial ballot.
  const conclusion: PreOpenEstimateOut["conclusion"] =
    missingFactors.length > 0
      ? null
      : bullVotes > bearVotes
        ? "bull"
        : bearVotes > bullVotes
          ? "bear"
          : "neutral";
  return {
    ok: conclusion != null,
    conclusion,
    conclusionLabel:
      conclusion === "bull"
        ? "偏多，開盤偏向開高"
        : conclusion === "bear"
          ? "偏空，開盤偏向開低"
          : conclusion === "neutral"
            ? "中性，票數相同、開盤方向不明"
            : `資料不足，暫不判斷（缺：${missingFactors.join("、")}）`,
    bullVotes,
    bearVotes,
    totalVotes: 5,
    factors,
    missingFactors,
    updatedAt: market.snapshotAt,
    snapshotAt: market.snapshotAt,
  };
}

type UsWatchStockData = {
  symbol: string;
  name: string;
  date: string;
  close: number;
  changePct: number;
  status: IntlSessionStatus;
};

export async function fetchUsWatchStocks(): Promise<UsWatchStockData[]> {
  // Reads the shared 1y bar-store (fetchYearBars) and takes the last
  // two bars per ticker — the same close / changePct the old
  // dedicated 3mo fetch computed. There is deliberately no result
  // cache here any more: the bar-store is the single caching layer,
  // so TTL semantics cannot disagree between two stacked caches.
  const fetched = await Promise.all(
    US_WATCH_STOCKS.map(async (s) => {
      try {
        const bars = await fetchYearBars(s.symbol, "America/New_York");
        if (bars.length < 2) return null;
        const lastBar = bars[bars.length - 1];
        const prevBar = bars[bars.length - 2];
        if (!lastBar || !prevBar) return null;
        const close = lastBar.close;
        const prev = prevBar.close;
        const last: IntlIndexDay = {
          date: lastBar.date,
          close: Math.round(close * 100) / 100,
          changePct:
            prev > 0
              ? Math.round(((close - prev) / prev) * 10000) / 100
              : 0,
        };
        const def: IntlIndexDef = {
          key: s.symbol,
          yahoo: s.symbol,
          name: s.name,
          tz: "America/New_York",
          group: "us",
          closeMin: 16 * 60,
        };
        return {
          symbol: s.symbol,
          name: s.name,
          date: last.date,
          close: last.close,
          changePct: last.changePct,
          status: intlSessionStatus(def, last),
        } satisfies UsWatchStockData;
      } catch {
        return null;
      }
    }),
  );
  return fetched.filter((d): d is UsWatchStockData => d != null);
}

const usWatchStockOut = z.object({
  symbol: z.string(),
  name: z.string(),
  // Latest session date (YYYY-MM-DD, America/New_York).
  date: z.string(),
  // Latest close (or intraday value while the session runs), USD.
  close: z.number(),
  changePct: z.number(),
  status: z.enum(["prev_close", "intraday", "closed_today"]),
});

export const usWatchlistResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  stocks: z.array(usWatchStockOut),
});

export async function computeUsSignalLights(
  ruleState: SignalRuleState,
): Promise<SignalLightStockResult[]> {
  return computeSignalLightsFor(
    ruleState,
    US_WATCH_STOCKS,
    fetchUsYearBars,
    completedUsBars,
  );
}

export async function buildSignalLights(ctx: Ctx): Promise<SignalLightsOut> {
  const ruleState = await loadSignalRuleState(ctx, SIGNAL_MARKET);
  const cacheKey = `${ruleState.activeRule}|${ruleState.effectiveFrom ?? ""}${ruleState.loadError ? "|load-error" : ""}`;
  const cachedLights = signalLightsCache.get(cacheKey);
  if (cachedLights) return cachedLights;
  const storedFirst = await storedSignalStocksIfCurrent(
    ctx,
    SIGNAL_MARKET,
    US_WATCH_STOCKS.map((s) => s.symbol),
    6,
    "America/New_York",
    16 * 60,
  );
  if (storedFirst) {
    const asOf = storedFirst.reduce<string | null>(
      (m, s) => (s.date && (m == null || s.date > m) ? s.date : m),
      null,
    );
    return {
      ok: true,
      message: `美股燈號（${signalRuleLabel(ruleState.activeRule)}；已存燈號，基準日 ${asOf ?? ""}，每日美股收盤後更新）`,
      asOf,
      ruleState: signalRuleStateOutOf(ruleState),
      stocks: storedFirst,
    };
  }
  const computed = await computeUsSignalLights(ruleState);
  const { stocks, asOf, fallbackCount } = await assembleSignalStocks(
    ctx,
    SIGNAL_MARKET,
    computed,
    6,
    "America/New_York",
    ruleState.loadError == null,
  );
  const value: SignalLightsOut = {
    ok: stocks.some((s) => s.light !== "insufficient"),
    message: `美股燈號試算完成（${signalRuleLabel(ruleState.activeRule)}${ruleState.pending ? `；v2 已判定採用，自 ${ruleState.effectiveFrom} 起生效` : ""}）${ruleState.loadError ? "；規則狀態查詢失敗，生效規則未知，本次試算未寫入歷史" : ""}${fallbackCount > 0 ? `；即時日線暫時無法取得，${fallbackCount} 檔顯示已存燈號（基準日見各檔）` : ""}`,
    asOf,
    ruleState: signalRuleStateOutOf(ruleState),
    stocks,
  };
  // A fallback round is not cached: the next read retries the
  // live fetch instead of pinning stored lights for 10 minutes.
  if (value.ok && fallbackCount === 0 && ruleState.loadError == null) {
    signalLightsCache.set(value, cacheKey);
  }
  return value;
}
