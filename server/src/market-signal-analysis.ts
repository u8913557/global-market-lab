import {
  INTL_CACHE_MS,
  TW_SIGNAL_MARKET,
  TW_SIGNAL_STOCKS,
  TtlSlotCache,
  assembleSignalStocks,
  computeSignalLightsFor,
  loadSignalRuleState,
  signalRuleLabel,
  signalRuleStateOutOf,
  type SignalLightStockResult,
  type SignalLightsOut,
  type SignalRuleState,
  type UsYearBar,
} from "./shared-international";
import { taipeiNowParts } from "./shared-market-runtime";
import { type Ctx } from "./runtime";
import { fetchTwYearBars } from "./market-taiwan-bars";
import { storedSignalStocksIfCurrent } from "./market-signal-sessions";

/** Trim the intraday bar and judge staleness for one Taiwan
 *  ticker's bars (13:30 Asia/Taipei close; 14-day freshness bound
 *  sized for the Lunar New Year closure — see the Phase 3 note). */
export function completedTwBars(bars: UsYearBar[]): {
  bars: UsYearBar[];
  stale: boolean;
} {
  const now = taipeiNowParts();
  let usable = bars;
  const last = bars[bars.length - 1];
  if (last && last.date === now.today && now.minutes < 13 * 60 + 30) {
    usable = bars.slice(0, -1);
  }
  const lastUsable = usable[usable.length - 1];
  if (!lastUsable) return { bars: usable, stale: true };
  const ageDays =
    (new Date(`${now.today}T00:00:00Z`).getTime() -
      new Date(`${lastUsable.date}T00:00:00Z`).getTime()) /
    86_400_000;
  return { bars: usable, stale: ageDays > 14 };
}

export async function computeTwSignalLights(
  ruleState: SignalRuleState,
  ctx?: Ctx,
): Promise<SignalLightStockResult[]> {
  return computeSignalLightsFor(
    ruleState,
    TW_SIGNAL_STOCKS,
    (symbol) => fetchTwYearBars(symbol, ctx),
    completedTwBars,
  );
}

export const twSignalLightsCache = new TtlSlotCache<SignalLightsOut>(INTL_CACHE_MS);

export async function buildTwSignalLights(ctx: Ctx): Promise<SignalLightsOut> {
  const ruleState = await loadSignalRuleState(ctx, TW_SIGNAL_MARKET);
  const cacheKey = `${ruleState.activeRule}|${ruleState.effectiveFrom ?? ""}${ruleState.loadError ? "|load-error" : ""}`;
  const cachedLights = twSignalLightsCache.get(cacheKey);
  if (cachedLights) return cachedLights;
  const storedFirst = await storedSignalStocksIfCurrent(
    ctx,
    TW_SIGNAL_MARKET,
    TW_SIGNAL_STOCKS.map((s) => s.symbol),
    14,
    "Asia/Taipei",
    13 * 60 + 30,
  );
  if (storedFirst) {
    const asOf = storedFirst.reduce<string | null>(
      (m, s) => (s.date && (m == null || s.date > m) ? s.date : m),
      null,
    );
    return {
      ok: true,
      message: `台股燈號（${signalRuleLabel(ruleState.activeRule)}；已存燈號，基準日 ${asOf ?? ""}，每日台股收盤後更新）`,
      asOf,
      ruleState: signalRuleStateOutOf(ruleState),
      stocks: storedFirst,
    };
  }
  const computed = await computeTwSignalLights(ruleState, ctx);
  const { stocks, asOf, fallbackCount } = await assembleSignalStocks(
    ctx,
    TW_SIGNAL_MARKET,
    computed,
    14,
    "Asia/Taipei",
    ruleState.loadError == null,
  );
  const value: SignalLightsOut = {
    ok: stocks.some((s) => s.light !== "insufficient"),
    message: `台股燈號試算完成（${signalRuleLabel(ruleState.activeRule)}${ruleState.pending ? `；v2 已判定採用，自 ${ruleState.effectiveFrom} 起生效` : ""}）${ruleState.loadError ? "；規則狀態查詢失敗，生效規則未知，本次試算未寫入歷史" : ""}${fallbackCount > 0 ? `；即時日線暫時無法取得，${fallbackCount} 檔顯示已存燈號（基準日見各檔）` : ""}`,
    asOf,
    ruleState: signalRuleStateOutOf(ruleState),
    stocks,
  };
  // A fallback round is not cached: the next read retries the
  // live fetch instead of pinning stored lights for 10 minutes.
  if (value.ok && fallbackCount === 0 && ruleState.loadError == null) {
    twSignalLightsCache.set(value, cacheKey);
  }
  return value;
}
