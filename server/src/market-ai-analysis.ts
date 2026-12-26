import { type Ctx } from "./runtime";
import { loadSharedMarketSnapshot, sharedMarketStateKey } from "./market-market-snapshot";
import { smaArray } from "./shared-prediction-engine";
import { clamp } from "./shared-model-params";
import {
  AI_FACTOR_KEYS,
  AI_FACTOR_LABEL,
  aiFmtNum,
  aiFmtPct,
  aiModelStateToOut,
  aiSignalsCache,
  aiSwingLevels,
  loadAiModelState,
  loadCombinedPositions,
  type AiFactorKey,
  type AiSignalRow,
  type AiSignalsOut,
} from "./shared-ai-judgments";
import {
  WATCHLIST_STOCKS,
  latestQuoteBySymbol,
  loadMarket,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import { fetchTaifexFutures } from "./market-report-inputs";
import { type UsYearBar } from "./shared-international";
import * as schema from "./schema";
import { isoAddDays } from "./shared-etf-history";
import { and, asc, desc, gte, inArray } from "drizzle-orm";
import { fetchTwYearBarsRouted } from "./market-taiwan-bars";
import { completedTwBars } from "./market-signal-analysis";
import { computeFactorBundle } from "./market-factor-analysis";
import { fetchMisEtfNav, type MisEtfNavRow } from "./shared-fundamentals";
import { meanOf, percentileScores, type RawFactorRow } from "./shared-focus-market";

/** Every number in the model's answer must already appear in the
 *  facts (or the question itself) — same value, commas and a
 *  trailing % aside. Rounding or unit conversion （萬／億） fails the
 *  check and the deterministic draft is used instead, so the
 *  displayed answer always reconciles with its source page.
 *  Dates are checked separately as whole dates, not as loose
 *  number tokens: date/time spans (YYYY-MM-DD, YYYY-MM, 中文年月日，
 *  年第N季 / YYYYQN, M月D日, bare M月, HH:MM) are lifted out of both
 *  sides before the number check — so their components neither
 *  enter the allowed-number pool nor let an invented date pass by
 *  assembling unrelated numbers — and every date in the answer
 *  must match a date the
 *  facts (or question) actually mention, in any format. A fuller
 *  facts date also allows its coarser forms (2026-12-16 allows
 *  2026年12月 / 12月16日 / 12月 / 2026年）, never the reverse: a
 *  day or month the facts never stated fails. */
export function askAnswerNumbersOk(answer: string, allowedText: string): boolean {
  const pad = (n: string): string => n.padStart(2, "0");
  const validYmd = (m: string, d?: string): boolean =>
    Number(m) >= 1 &&
    Number(m) <= 12 &&
    (d == null || (Number(d) >= 1 && Number(d) <= 31));
  // Lift date/time spans out of `text`, returning the remaining
  // text plus canonical keys: D:YYYY-MM-DD, YM:YYYY-MM, MD:MM-DD,
  // Y:YYYY, M:MM, Q:YYYY-N, T:HH:MM[:SS]. Spans whose fields are
  // out of range (e.g. a price like 2026-99) are left in place for
  // the plain number check.
  const extractDates = (text: string): { rest: string; keys: string[] } => {
    const keys: string[] = [];
    const rest = text.replace(
      /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})|(\d{4})[-/](\d{1,2})|民國\s*(\d{2,3})\s*年\s*(?:(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?|(\d{4})\s*年\s*(?:第?\s*(\d)\s*季|(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?)?|(\d{4})\s*[Qq](\d)|(\d{1,2})\s*月\s*(\d{1,2})\s*日|(?<![\d年月個])(\d{1,2})\s*月(?![\d日])|(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])|(\d{1,2}):(\d{2})(?::(\d{2}))?/g,
      (whole, ...g: (string | undefined)[]) => {
        const [
          isoY, isoM, isoD,
          ymY, ymM,
          rocY, rocM, rocD,
          zhY, zhQ, zhM, zhD,
          qY, qN,
          mdM, mdD,
          bareM,
          slashM, slashD,
          tH, tMin, tSec,
        ] = g;
        let key: string | null = null;
        if (isoY != null && isoM != null && isoD != null) {
          if (validYmd(isoM, isoD)) key = `D:${isoY}-${pad(isoM)}-${pad(isoD)}`;
        } else if (ymY != null && ymM != null) {
          if (validYmd(ymM)) key = `YM:${ymY}-${pad(ymM)}`;
        } else if (rocY != null) {
          const y = String(Number(rocY) + 1911);
          if (rocM == null) key = `Y:${y}`;
          else if (validYmd(rocM, rocD))
            key =
              rocD != null
                ? `D:${y}-${pad(rocM)}-${pad(rocD)}`
                : `YM:${y}-${pad(rocM)}`;
        } else if (zhY != null) {
          if (zhQ != null) {
            if (Number(zhQ) >= 1 && Number(zhQ) <= 4) key = `Q:${zhY}-${zhQ}`;
          } else if (zhM == null) key = `Y:${zhY}`;
          else if (validYmd(zhM, zhD))
            key =
              zhD != null
                ? `D:${zhY}-${pad(zhM)}-${pad(zhD)}`
                : `YM:${zhY}-${pad(zhM)}`;
        } else if (qY != null && qN != null) {
          if (Number(qN) >= 1 && Number(qN) <= 4) key = `Q:${qY}-${qN}`;
        } else if (mdM != null && mdD != null) {
          if (validYmd(mdM, mdD)) key = `MD:${pad(mdM)}-${pad(mdD)}`;
        } else if (bareM != null) {
          if (validYmd(bareM)) key = `M:${pad(bareM)}`;
        } else if (slashM != null && slashD != null) {
          if (validYmd(slashM, slashD))
            key = `MD:${pad(slashM)}-${pad(slashD)}`;
        } else if (tH != null && tMin != null) {
          if (
            Number(tH) <= 23 &&
            Number(tMin) <= 59 &&
            (tSec == null || Number(tSec) <= 59)
          )
            key = `T:${pad(tH)}:${tMin}${tSec != null ? `:${tSec}` : ""}`;
        }
        if (key == null) return whole;
        keys.push(key);
        return " ";
      },
    );
    return { rest, keys };
  };
  const allowedDates = extractDates(allowedText);
  const answerDates = extractDates(answer);
  // Expand each facts date into the coarser forms an answer may
  // legitimately restate it in; finer forms are never invented.
  const allowedDateKeys = new Set<string>();
  for (const key of allowedDates.keys) {
    allowedDateKeys.add(key);
    const [kind, value = ""] = key.split(/:(.*)/s);
    const parts = value.split("-");
    if (kind === "D") {
      allowedDateKeys.add(`YM:${parts[0]}-${parts[1]}`);
      allowedDateKeys.add(`MD:${parts[1]}-${parts[2]}`);
      allowedDateKeys.add(`Y:${parts[0]}`);
      allowedDateKeys.add(`M:${parts[1]}`);
    } else if (kind === "YM" || kind === "Q") {
      allowedDateKeys.add(`Y:${parts[0]}`);
      if (kind === "YM") allowedDateKeys.add(`M:${parts[1]}`);
    } else if (kind === "MD") {
      allowedDateKeys.add(`M:${parts[0]}`);
    } else if (kind === "T" && value.split(":").length === 3) {
      allowedDateKeys.add(`T:${value.slice(0, 5)}`);
    }
  }
  if (!answerDates.keys.every((k) => allowedDateKeys.has(k))) return false;
  const normalize = (raw: string): string => {
    const value = Number.parseFloat(raw.replace(/,/g, "").replace(/%$/, ""));
    return Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : raw;
  };
  const allowed = new Set(
    (allowedDates.rest.match(/-?[0-9][0-9,]*(?:\.[0-9]+)?%?/g) ?? []).map(normalize),
  );
  const used = answerDates.rest.match(/-?[0-9][0-9,]*(?:\.[0-9]+)?%?/g) ?? [];
  return used.every((n) => allowed.has(normalize(n)));
}

// Market-regime score (0-100) shared by every stock's 市場狀態
// factor before the per-stock beta tilt. Components with no real
// input are dropped and named in the evidence; all missing = null.
async function computeAiMarketRegime(ctx: Ctx): Promise<{
  score: number | null;
  evidence: string[];
}> {
  const evidence: string[] = [];
  const parts: Array<{ score: number; weight: number }> = [];
  // One shared market snapshot for 趨勢/美股/費半/夜盤 legs; 廣度
  // stays the whole-market closing snapshot (loadMarket, dated).
  const shared = await loadSharedMarketSnapshot();
  try {
    const history = shared.indexHistory;
    const closes = history.map((d) => d.close);
    const last = history[history.length - 1];
    if (last && closes.length >= 60) {
      const ma20 = smaArray(closes, 20)[closes.length - 1] ?? null;
      const ma60 = smaArray(closes, 60)[closes.length - 1] ?? null;
      const prev20 = closes[closes.length - 21] ?? null;
      const mom20 =
        prev20 != null && prev20 > 0
          ? (last.close / prev20 - 1) * 100
          : null;
      let trend = 50;
      if (ma20 != null && ma20 > 0) {
        trend += clamp((last.close / ma20 - 1) * 100 * 4, -25, 25);
      }
      if (ma60 != null && ma60 > 0) {
        trend += clamp((last.close / ma60 - 1) * 100 * 2, -15, 15);
      }
      if (mom20 != null) trend += clamp(mom20 * 1.5, -10, 10);
      trend = clamp(trend, 0, 100);
      parts.push({ score: trend, weight: 45 });
      evidence.push(
        `加權指數 ${last.date} 收 ${last.close.toLocaleString("en-US")}（${aiFmtPct(last.changePct, 2)}），20 日均線 ${aiFmtNum(ma20, 0)}、60 日均線 ${aiFmtNum(ma60, 0)}、近 20 日 ${aiFmtPct(mom20)}（證交所 FMTQIK）`,
      );
    } else {
      evidence.push("加權指數歷史資料不足，趨勢分項未計入");
    }
  } catch {
    evidence.push("加權指數歷史抓取失敗，趨勢分項未計入");
  }
  try {
    const market = await loadMarket(ctx);
    const b = market?.breadth;
    if (
      market &&
      b &&
      b.listedUp != null &&
      b.listedDown != null &&
      b.listedUp + b.listedDown > 0
    ) {
      const upRatio = (b.listedUp / (b.listedUp + b.listedDown)) * 100;
      parts.push({ score: clamp(upRatio, 0, 100), weight: 15 });
      evidence.push(
        `上市漲跌家數 ${market.tradeDate}：漲 ${b.listedUp} 家、跌 ${b.listedDown} 家（證交所 STOCK_DAY_ALL／櫃買中心）`,
      );
    } else {
      evidence.push("全市場漲跌家數資料不足，廣度分項未計入");
    }
  } catch {
    evidence.push("全市場快照讀取失敗，廣度分項未計入");
  }
  try {
    const intl = shared.intl;
    const latestOf = (key: string) => {
      const d = intl.find((i) => i.def.key === key);
      const day = d?.days[d.days.length - 1];
      return d && day ? { name: d.def.name, day } : null;
    };
    const us = ["spx", "ixic", "dji"]
      .map(latestOf)
      .filter((x): x is NonNullable<typeof x> => x != null);
    if (us.length > 0) {
      const mean =
        us.reduce((s, x) => s + x.day.changePct, 0) / us.length;
      parts.push({ score: clamp(50 + mean * 12, 0, 100), weight: 25 });
      evidence.push(
        `美股隔夜：${us.map((x) => `${x.name} ${aiFmtPct(x.day.changePct, 2)}（${x.day.date}）`).join("、")}（Yahoo Finance）`,
      );
    } else {
      evidence.push("美股指數資料不足，隔夜分項未計入");
    }
    const sox = latestOf("sox");
    if (sox) {
      parts.push({
        score: clamp(50 + sox.day.changePct * 10, 0, 100),
        weight: 15,
      });
      evidence.push(
        `費城半導體 ${aiFmtPct(sox.day.changePct, 2)}（${sox.day.date}，Yahoo Finance）`,
      );
    } else {
      evidence.push("費城半導體資料不足，該分項未計入");
    }
  } catch {
    evidence.push("國際指數抓取失敗，美股／費半分項未計入");
  }
  try {
    const futures = await fetchTaifexFutures();
    if (futures.tx?.nightUsable && futures.tx.nightPct != null) {
      parts.push({
        score: clamp(50 + futures.tx.nightPct * 15, 0, 100),
        weight: 20,
      });
      evidence.push(
        `台指期夜盤 ${futures.tx.nightLast ?? "—"}，較前一交易日日盤結算 ${aiFmtPct(futures.tx.nightPct, 2)}（${futures.tx.nightSource ?? "夜盤行情"}${futures.tx.nightLabel ? `，${futures.tx.nightLabel}` : ""}${futures.tx.nightQuoteTime ? `，報價時間 ${futures.tx.nightQuoteTime} 台北` : ""}）`,
      );
    } else {
      evidence.push(
        `台指期夜盤資料不足或過期，該分項未計入${futures.tx?.nightNote ? `（${futures.tx.nightNote}）` : ""}`,
      );
    }
  } catch {
    evidence.push("台指期資料抓取失敗，夜盤分項未計入");
  }
  if (parts.length === 0) return { score: null, evidence };
  const totalW = parts.reduce((s, p) => s + p.weight, 0);
  const score =
    Math.round(
      (parts.reduce((s, p) => s + p.score * p.weight, 0) / totalW) * 10,
    ) / 10;
  return { score, evidence };
}

// Stored daily bars per watchlist symbol (twse_daily_bars, the
// backfill store) for swing support/resistance; symbols with too
// few stored bars fall back to the routed year-bars fetch.
async function loadAiBars(
  ctx: Ctx,
): Promise<Map<string, { bars: UsYearBar[]; source: string }>> {
  const db = ctx.db<typeof schema>();
  const symbols = WATCHLIST_STOCKS.map((s) => s.symbol);
  const cutoff = isoAddDays(taipeiNowParts().today, -220);
  const rows = await db
    .select()
    .from(schema.twseDailyBars)
    .where(
      and(
        inArray(schema.twseDailyBars.code, symbols),
        gte(schema.twseDailyBars.date, cutoff),
      ),
    )
    .orderBy(asc(schema.twseDailyBars.date));
  const bySymbol = new Map<string, UsYearBar[]>();
  const sourceBySymbol = new Map<string, string>();
  for (const r of rows) {
    if (r.open == null || r.high == null || r.low == null) continue;
    const list = bySymbol.get(r.code) ?? [];
    list.push({
      date: r.date,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volumeShares,
    });
    bySymbol.set(r.code, list);
    if (r.source) sourceBySymbol.set(r.code, r.source);
  }
  const out = new Map<string, { bars: UsYearBar[]; source: string }>();
  await Promise.all(
    symbols.map(async (symbol) => {
      const stored = bySymbol.get(symbol) ?? [];
      if (stored.length >= 20) {
        out.set(symbol, {
          bars: stored,
          source:
            sourceBySymbol.get(symbol) === "YAHOO"
              ? "Yahoo Finance 日線（已存）"
              : "證交所 STOCK_DAY／MI_INDEX（已存）",
        });
        return;
      }
      try {
        const routed = await fetchTwYearBarsRouted(symbol, false, ctx);
        const { bars } = completedTwBars(routed.value);
        out.set(symbol, {
          bars,
          source: `${routed.sourceLabel} 日線${routed.fellBack ? `（備援：${routed.fallbackReason ?? ""}）` : ""}`,
        });
      } catch {
        out.set(symbol, { bars: stored, source: "日線資料不足" });
      }
    }),
  );
  return out;
}

export async function computeAiSignals(
  ctx: Ctx,
  opts: { force?: boolean } = {},
): Promise<AiSignalsOut> {
  const state = await loadAiModelState(ctx);
  const shared = await loadSharedMarketSnapshot();
  const cacheKey = `${state.version}|${JSON.stringify(state.weights)}|${state.upThreshold}|${state.downThreshold}|${state.rangeK}|${state.confidenceCap}|${sharedMarketStateKey(shared)}`;
  if (
    !opts.force &&
    aiSignalsCache.current &&
    aiSignalsCache.current.key === cacheKey &&
    Date.now() - aiSignalsCache.current.at < 10 * 60 * 1000
  ) {
    return aiSignalsCache.current.value;
  }
  const db = ctx.db<typeof schema>();
  const [bundle, positions, quotes, regime, barsBySymbol, etfNav, revenueRows] =
    await Promise.all([
      computeFactorBundle(ctx),
      loadCombinedPositions(ctx),
      latestQuoteBySymbol(ctx),
      computeAiMarketRegime(ctx),
      loadAiBars(ctx),
      fetchMisEtfNav().catch(() => new Map<string, MisEtfNavRow>()),
      db
        .select()
        .from(schema.twseRevenueMonthly)
        .where(
          inArray(
            schema.twseRevenueMonthly.code,
            WATCHLIST_STOCKS.map((s) => s.symbol),
          ),
        )
        .orderBy(desc(schema.twseRevenueMonthly.yearMonth)),
    ]);
  const revenueBySymbol = new Map<
    string,
    { yearMonth: string; yoyPct: number | null; cumYoyPct: number | null }
  >();
  for (const r of revenueRows) {
    if (!revenueBySymbol.has(r.code)) {
      revenueBySymbol.set(r.code, {
        yearMonth: r.yearMonth,
        yoyPct: r.yoyPct,
        cumYoyPct: r.cumYoyPct,
      });
    }
  }
  const rows = bundle.rows;
  const pctOf = (
    pick: (r: RawFactorRow) => number | null,
    invert: boolean,
  ) =>
    percentileScores(
      rows.map((r) => ({ symbol: r.symbol, value: pick(r) })),
      invert,
    );
  const mom20P = pctOf((r) => r.mom20, false);
  const mom60P = pctOf((r) => r.mom60, false);
  const mom120P = pctOf((r) => r.mom120, false);
  const peP = pctOf((r) => r.peForScore, true);
  const pbP = pctOf((r) => r.pbForScore, true);
  const bwYieldP = pctOf((r) => r.bwYield, false);
  const divYieldP = pctOf((r) => r.divYield, false);
  const hvP = pctOf((r) => r.hv20, true);
  const atrPctP = pctOf((r) => r.atrPct, true);
  const ddP = pctOf((r) => r.maxDrawdownPct, false);

  const outRows: AiSignalRow[] = rows.map((r) => {
    const pos = positions.get(r.symbol);
    const quote = quotes.get(r.symbol);
    const price = quote?.latest ?? r.close;
    const missing: string[] = [];

    // 趨勢動能： cross-sectional momentum percentile (70%) + MA/RSI
    // alignment (30%). Either leg alone still scores, disclosed.
    const momScore = meanOf([
      mom20P.get(r.symbol) ?? null,
      mom60P.get(r.symbol) ?? null,
      mom120P.get(r.symbol) ?? null,
    ]);
    let alignScore: number | null = null;
    if (price != null && (r.ma20 != null || r.ma60 != null)) {
      let pts = 0;
      let legs = 0;
      if (r.ma20 != null) {
        legs += 1;
        if (price > r.ma20) pts += 1;
      }
      if (r.ma20 != null && r.ma60 != null) {
        legs += 1;
        if (r.ma20 > r.ma60) pts += 1;
      }
      if (r.ma60 != null) {
        legs += 1;
        if (price > r.ma60) pts += 1;
      }
      if (r.rsi14 != null) {
        legs += 1;
        if (r.rsi14 >= 50 && r.rsi14 <= 72) pts += 1;
        else if (r.rsi14 > 72 && r.rsi14 <= 80) pts += 0.5;
      }
      alignScore = legs > 0 ? (pts / legs) * 100 : null;
    }
    const trendScore =
      momScore != null && alignScore != null
        ? Math.round((momScore * 0.7 + alignScore * 0.3) * 10) / 10
        : (momScore ?? alignScore);
    if (trendScore == null) missing.push("趨勢動能（日線歷史不足）");

    // 估值基本面： BWIBBU value percentile + dividend yield (70%)
    // + latest monthly-revenue YoY mapped absolute (30%).
    const valueScore = meanOf([
      peP.get(r.symbol) ?? null,
      pbP.get(r.symbol) ?? null,
      bwYieldP.get(r.symbol) ?? null,
      divYieldP.get(r.symbol) ?? null,
    ]);
    const rev = revenueBySymbol.get(r.symbol);
    const revScore =
      rev?.yoyPct != null
        ? clamp(50 + clamp(rev.yoyPct, -50, 50) * 0.8, 0, 100)
        : null;
    // ETF 折溢價 (證交所 MIS 淨值揭露): discount scores higher.
    const navRow = etfNav.get(r.symbol);
    const premiumScore =
      navRow?.premiumPct != null
        ? clamp(50 - clamp(navRow.premiumPct, -3, 3) * 10, 0, 100)
        : null;
    const valuationParts: Array<{ score: number; weight: number }> = [];
    if (valueScore != null) valuationParts.push({ score: valueScore, weight: 0.5 });
    if (revScore != null) valuationParts.push({ score: revScore, weight: 0.3 });
    if (premiumScore != null)
      valuationParts.push({ score: premiumScore, weight: 0.2 });
    const valuationScore =
      valuationParts.length > 0
        ? Math.round(
            (valuationParts.reduce((sum, x) => sum + x.score * x.weight, 0) /
              valuationParts.reduce((sum, x) => sum + x.weight, 0)) *
              10,
          ) / 10
        : null;
    if (valuationScore == null) {
      missing.push("估值基本面（BWIBBU／股息／月營收／ETF折溢價皆無此檔資料）");
    }

    // 市場狀態： shared regime with a beta tilt.
    const marketScore =
      regime.score == null
        ? null
        : Math.round(
            clamp(
              regime.score +
                (r.beta != null
                  ? (r.beta - 1) * (regime.score - 50) * 0.3
                  : 0),
              0,
              100,
            ) * 10,
          ) / 10;
    if (marketScore == null) missing.push("市場狀態（大盤資料不足）");

    // 波動風險： higher = calmer (inverted volatility percentile).
    const volatilityScore = meanOf([
      hvP.get(r.symbol) ?? null,
      atrPctP.get(r.symbol) ?? null,
      ddP.get(r.symbol) ?? null,
    ]);
    if (volatilityScore == null) missing.push("波動風險（波動資料不足）");

    // 新聞情境： MOPS announcement sentiment; no announcement or AI
    // scoring failure stays 資料不足， never a neutral fill.
    const newsScore =
      r.sentimentScore != null
        ? Math.round(((r.sentimentScore + 100) / 2) * 10) / 10
        : null;
    if (newsScore == null) {
      missing.push(
        bundle.sentimentOk
          ? "新聞情境（近 45 日無重大訊息公告）"
          : "新聞情境（AI 情緒評分未回應）",
      );
    }

    const round1 = (v: number | null) =>
      v == null ? null : Math.round(v * 10) / 10;
    const factorScores: Record<AiFactorKey, number | null> = {
      trend: round1(trendScore),
      valuation: round1(valuationScore),
      market: round1(marketScore),
      volatility: round1(volatilityScore),
      news: round1(newsScore),
    };
    const totalWeight = AI_FACTOR_KEYS.reduce(
      (s, k) => s + state.weights[k],
      0,
    );
    let availWeight = 0;
    let weighted = 0;
    for (const k of AI_FACTOR_KEYS) {
      const s = factorScores[k];
      if (s != null && state.weights[k] > 0) {
        availWeight += state.weights[k];
        weighted += s * state.weights[k];
      }
    }
    const composite =
      availWeight > 0 ? Math.round((weighted / availWeight) * 10) / 10 : null;
    const coverage = totalWeight > 0 ? availWeight / totalWeight : 0;
    let confidence: number | null = null;
    if (composite != null) {
      const present = AI_FACTOR_KEYS.map((k) => factorScores[k]).filter(
        (s): s is number => s != null,
      );
      const mean =
        present.length > 0
          ? present.reduce((s, v) => s + v, 0) / present.length
          : composite;
      const stdev =
        present.length > 1
          ? Math.sqrt(
              present.reduce((s, v) => s + (v - mean) ** 2, 0) /
                present.length,
            )
          : 0;
      let conf = 50 + Math.min(Math.abs(composite - 50), 40) * 0.7;
      conf *= 0.55 + 0.45 * coverage;
      if (stdev > 35) conf -= 14;
      else if (stdev > 25) conf -= 8;
      confidence =
        Math.round(clamp(conf, 35, state.confidenceCap) * 10) / 10;
    }
    const direction: AiSignalRow["direction"] =
      composite == null
        ? "insufficient"
        : composite >= state.upThreshold
          ? "up"
          : composite <= state.downThreshold
            ? "down"
            : "flat";

    const barInfo = barsBySymbol.get(r.symbol);
    const { support, resistance } = aiSwingLevels(barInfo?.bars ?? [], price);
    const atr = r.atr14;
    let stopRef: number | null = null;
    if (price != null) {
      const candidates: number[] = [];
      if (support != null) candidates.push(support * 0.985);
      if (atr != null) candidates.push(price - 2.5 * atr);
      const belowPrice = candidates.filter((c) => c > 0 && c < price);
      stopRef =
        belowPrice.length > 0 ? round2(Math.max(...belowPrice)) : null;
    }
    const dailySigma =
      atr ??
      (r.hv20 != null && price != null
        ? (price * (r.hv20 / 100)) / Math.sqrt(252)
        : null);
    const expectedLow =
      price != null && dailySigma != null
        ? round2(price - state.rangeK * dailySigma)
        : null;
    const expectedHigh =
      price != null && dailySigma != null
        ? round2(price + state.rangeK * dailySigma)
        : null;
    const invalidation =
      direction === "up"
        ? `跌破支撐 ${support != null ? support : "（資料不足）"} 或綜合分數跌破 ${state.downThreshold}，偏多跡象失效`
        : direction === "down"
          ? `站上壓力 ${resistance != null ? resistance : "（資料不足）"} 或綜合分數站上 ${state.upThreshold}，偏空跡象失效`
          : direction === "flat"
            ? `突破壓力 ${resistance != null ? resistance : "（資料不足）"} 轉偏多、跌破支撐 ${support != null ? support : "（資料不足）"} 轉偏空`
            : "資料不足，無法判定失效條件";

    const factors: AiSignalRow["factors"] = [
      {
        key: "trend",
        label: AI_FACTOR_LABEL.trend,
        score: factorScores.trend,
        weight: state.weights.trend,
        evidence: [
          `近 20 日 ${aiFmtPct(r.mom20)}、60 日 ${aiFmtPct(r.mom60)}、120 日 ${aiFmtPct(r.mom120)}（觀察名單相對排名）`,
          `收盤 vs 20 日均線 ${aiFmtPct(r.vsMa20Pct)}、vs 60 日均線 ${aiFmtPct(r.vsMa60Pct)}，RSI14 ${aiFmtNum(r.rsi14, 1)}`,
        ],
        source: `證交所 STOCK_DAY 日線（基準日 ${r.dataDate}，${r.sessions} 個交易日）`,
      },
      {
        key: "valuation",
        label: AI_FACTOR_LABEL.valuation,
        score: factorScores.valuation,
        weight: state.weights.valuation,
        evidence: [
          `本益比 ${aiFmtNum(r.pe, 1)}、股價淨值比 ${aiFmtNum(r.pb)}、BWIBBU 殖利率 ${r.bwYield != null ? `${r.bwYield.toFixed(2)}%` : "資料不足"}、近一年股息殖利率 ${r.divYield != null ? `${r.divYield.toFixed(2)}%` : "資料不足"}`,
          rev
            ? `月營收 ${rev.yearMonth} 年增 ${aiFmtPct(rev.yoyPct)}、累計年增 ${aiFmtPct(rev.cumYoyPct)}`
            : "月營收資料不足（ETF 或未申報）",
          navRow?.premiumPct != null
            ? `ETF 折溢價 ${aiFmtPct(navRow.premiumPct, 2)}（估計淨值 ${aiFmtNum(navRow.estNav)}，${navRow.date} ${navRow.time}，證交所 MIS 淨值揭露）`
            : "ETF 折溢價資料不足或非 ETF",
        ],
        source: `證交所 BWIBBU_ALL（${bundle.bwibbuDate ?? "日期未取得"}）＋月營收申報（證交所／櫃買中心）`,
      },
      {
        key: "market",
        label: AI_FACTOR_LABEL.market,
        score: factorScores.market,
        weight: state.weights.market,
        evidence: [
          `市場狀態總分 ${regime.score != null ? regime.score.toFixed(1) : "資料不足"}，個股 Beta ${aiFmtNum(r.beta)}`,
        ],
        source: "證交所 FMTQIK／全市場快照／台指期夜盤（Yahoo 台灣站 WTX& 優先、期交所備援）／Yahoo Finance 國際指數",
      },
      {
        key: "volatility",
        label: AI_FACTOR_LABEL.volatility,
        score: factorScores.volatility,
        weight: state.weights.volatility,
        evidence: [
          `歷史波動率（20 日年化）${r.hv20 != null ? `${r.hv20.toFixed(1)}%` : "資料不足"}、ATR14 佔價 ${r.atrPct != null ? `${r.atrPct.toFixed(2)}%` : "資料不足"}、最大回撤 ${aiFmtPct(r.maxDrawdownPct)}（分數高＝波動低）`,
        ],
        source: `證交所 STOCK_DAY 日線（基準日 ${r.dataDate}）`,
      },
      {
        key: "news",
        label: AI_FACTOR_LABEL.news,
        score: factorScores.news,
        weight: state.weights.news,
        evidence: [
          r.sentimentScore != null
            ? `近 45 日重大訊息 ${r.sentimentCount} 則，AI 情緒平均 ${r.sentimentScore.toFixed(1)}（-100 至 +100），最新 ${r.sentimentLatestDate ?? "—"}`
            : bundle.sentimentOk
              ? "近 45 日無重大訊息公告，顯示資料不足（不以中性分填補）"
              : "AI 情緒評分未回應，顯示資料不足",
        ],
        source: "公開資訊觀測站重大訊息 t187ap04_L＋AI 情緒評分",
      },
    ];

    return {
      symbol: r.symbol,
      name: r.name,
      isHolding: (pos?.shares ?? 0) > 0,
      shares: pos?.shares ?? 0,
      avgCost: pos ? round2(pos.avgCost) : null,
      price: price != null ? round2(price) : null,
      priceDate: quote?.tradeDate ?? r.dataDate,
      changePct: quote?.changePct ?? null,
      composite,
      direction,
      confidence,
      factors,
      support,
      resistance,
      stopRef,
      expectedLow,
      expectedHigh,
      invalidation,
      missing,
    };
  });
  outRows.sort((a, b) => (b.composite ?? -1) - (a.composite ?? -1));
  const value: AiSignalsOut = {
    ok: outRows.some((r) => r.composite != null),
    message: `五因子跡象已計算（基準日 ${bundle.asOfDate}；分數為觀察名單相對排名與市場狀態的合成，資料不足因子不計入並降低信心度）`,
    asOf: bundle.asOfDate,
    generatedAt: new Date().toISOString(),
    model: aiModelStateToOut(state),
    marketScore: regime.score,
    marketEvidence: regime.evidence,
    rows: outRows,
    sources: [
      "證交所 MIS 即時報價",
      "證交所 STOCK_DAY 日線",
      "證交所 BWIBBU_ALL 估值",
      "證交所／櫃買中心月營收申報",
      "公開資訊觀測站重大訊息 t187ap04_L",
      "證交所 FMTQIK 加權指數歷史",
      "期交所台指期夜盤",
      "Yahoo Finance 國際指數（美股／費半）",
    ],
  };
  if (value.ok) {
    aiSignalsCache.current = { key: cacheKey, at: Date.now(), value };
  }
  return value;
}
