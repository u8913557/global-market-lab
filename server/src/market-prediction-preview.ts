import { TtlSlotCache, intlGroupLatest } from "./shared-international";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "./shared/constants";
import {
  TECH_SUB_DEFAULTS,
  callOfP,
  clamp,
  outcomeClass,
  paramsFingerprint,
  signalOut,
  techProbability,
  type IndexDay,
  type MethodParams,
  type PredictionPreview,
  type TechSubParams,
  upRatio,
} from "./shared-model-params";
import { chipsSnapshotOf, loadSharedMarketSnapshot } from "./market-market-snapshot";
import { z } from "./runtime";

// The preview is recomputed from ~10 external fetches; without a
// cache every page open paid that cost and the Today page's 大盤預測
// card stayed on 載入中 long enough to look missing. Cache keyed by
// the latest completed session in the fetched history: while the
// market is closed the inputs cannot change, so a cached result for
// the same asOf stays valid for the rest of the day; intraday it
// refreshes at most every 30 minutes.
export const PREVIEW_CACHE_MS = 30 * 60 * 1000;

const previewCache = new TtlSlotCache<PredictionPreview>(PREVIEW_CACHE_MS);

export async function computePredictionPreview(
  gp?: MethodParams,
  historyArg?: IndexDay[],
): Promise<PredictionPreview> {
  const sub: TechSubParams = {
    baseWindow: gp?.baseWindow ?? TECH_SUB_DEFAULTS.baseWindow,
    momWeight: gp?.momWeight ?? TECH_SUB_DEFAULTS.momWeight,
    momCap: gp?.momCap ?? TECH_SUB_DEFAULTS.momCap,
    devWeight: gp?.devWeight ?? TECH_SUB_DEFAULTS.devWeight,
    devCap: gp?.devCap ?? TECH_SUB_DEFAULTS.devCap,
  };
  const upT = gp?.upThreshold ?? DIRECTION_UP_THRESHOLD;
  const downT = gp?.downThreshold ?? DIRECTION_DOWN_THRESHOLD;
  const cacheKey = gp ? paramsFingerprint(gp) : "default";
  // One shared market snapshot for every leg of this trial
  // （指數歷史/籌碼/P-C/夜盤/國際） — the same copy 作戰室/日報/AI
  // read. historyArg lets the lock path share the one history it
  // already fetched; chips/intl still come from the snapshot.
  // The result cache keys on the snapshot fingerprint, so a new
  // night quote or intl session recomputes instead of serving a
  // 30-minute-old trial beside a fresh panel.
  const market = await loadSharedMarketSnapshot();
  const history = historyArg ?? market.indexHistory;
  const cachedFor = history[history.length - 1]?.date ?? null;
  const previewKey = `${cachedFor ?? ""}|${cacheKey}|${market.fingerprint}`;
  if (cachedFor != null) {
    const hit = previewCache.get(previewKey);
    if (hit !== undefined) return hit;
  }
  if (history.length < 30) {
    return {
      ok: false,
      message: "大盤歷史資料不足，暫時無法試算。",
      asOf: null,
      probability: null,
      direction: null,
      signals: [],
      marketStats: null,
      backtest: null,
    };
  }
  const lastIdx = history.length - 1;
  const last = history[lastIdx];
  if (!last) throw new Error("history empty");
  const signals: z.infer<typeof signalOut>[] = [];

  const base = upRatio(history.slice(-sub.baseWindow));
  signals.push({
    name: `基礎機率（近 ${sub.baseWindow} 日上漲比例）`,
    value: `${base.toFixed(1)}%`,
    adjustment: 0,
    note: "模型基準；每 5 個交易日重新檢視權重",
  });

  let probability = techProbability(history, lastIdx, sub);
  const techAdj = probability - base;
  signals.push({
    name: "技術面（5 日動能＋月線乖離）",
    value: `加權指數 ${last.close.toLocaleString("zh-TW")}（${last.date}）`,
    adjustment: Math.round(techAdj * 10) / 10,
    note: `5 日動能每 +1% 加 ${sub.momWeight} 點、月線乖離每 +1% 加 ${sub.devWeight} 點，各有上限`,
  });

  // Chips （法人買賣超／融資增減／台指期夜盤）: one shared snapshot
  // (fetchChipsSnapshot, unrounded values; null leg = 資料未取得）.
  // Signal order and adjustment order are unchanged: 法人、融資、
  // then the preview-only P/C ratio below, then 夜盤.
  const chips = chipsSnapshotOf(market);

  if (chips.foreignTrustYi != null) {
    const netYi = chips.foreignTrustYi;
    const adj = clamp(netYi * 0.015, -5, 5);
    probability = clamp(probability + adj, 5, 95);
    signals.push({
      name: "籌碼面（外資＋投信買賣超）",
      value: `${netYi >= 0 ? "買超" : "賣超"} ${Math.abs(Math.round(netYi)).toLocaleString("zh-TW")} 億元`,
      adjustment: Math.round(adj * 10) / 10,
      note: "證交所三大法人統計（最新完成交易日）",
    });
  } else {
    signals.push({
      name: "籌碼面（外資＋投信買賣超）",
      value: "資料未取得",
      adjustment: 0,
      note: "來源暫時無回應，本次試算不計入",
    });
  }

  if (chips.marginDeltaLots != null) {
    const deltaLots = chips.marginDeltaLots;
    const adj = clamp((deltaLots / 50000) * -1, -3, 3);
    probability = clamp(probability + adj, 5, 95);
    signals.push({
      name: "籌碼面（融資餘額增減）",
      value: `${deltaLots >= 0 ? "增加" : "減少"} ${Math.abs(Math.round(deltaLots)).toLocaleString("zh-TW")} 張`,
      adjustment: Math.round(adj * 10) / 10,
      note: "全市場融資餘額合計變化；融資大增視為過熱，反向調整",
    });
  } else {
    signals.push({
      name: "籌碼面（融資餘額增減）",
      value: "資料未取得",
      adjustment: 0,
      note: "來源暫時無回應，本次試算不計入",
    });
  }

  // Futures/options: TX options put/call OI ratio (TAIFEX), from
  // the same shared snapshot as every other leg.
  {
    const oiRatio = market.chips.putCallOiRatio;
    if (oiRatio != null) {
      const adj = clamp((50 - oiRatio) * 0.1, -4, 4);
      probability = clamp(probability + adj, 5, 95);
      signals.push({
        name: "選擇權 P/C 比（未平倉）",
        value: `${oiRatio.toFixed(2)}%`,
        adjustment: Math.round(adj * 10) / 10,
        note: "期交所臺指選擇權 Put/Call 未平倉比；低於 50% 偏多解讀",
      });
    } else {
      signals.push({
        name: "選擇權 P/C 比（未平倉）",
        value: "資料未取得",
        adjustment: 0,
        note: "來源暫時無回應，本次試算不計入",
      });
    }
  }

  // Futures night session (from the chips snapshot above): TX front
  // month 盤後 last vs the previous trading day's settlement.
  // Weight disclosed: +3 pp
  // per +1% night move, capped ±4 pp, on the unrounded percent.
  if (chips.nightPct != null && chips.nightLast != null && chips.nightMonth != null) {
    const nightPct = chips.nightPct;
    const nightLast = chips.nightLast;
    const month = chips.nightMonth;
    const adj = clamp(nightPct * 3, -4, 4);
    probability = clamp(probability + adj, 5, 95);
    // Yahoo WTX& carries no contract month — label it 近一
    // instead of inventing one.
    const monthLabel = month ? `${month.slice(0, 4)}/${month.slice(4)}` : "近一";
    signals.push({
      name: "台指期夜盤",
      value: `TX ${monthLabel} 夜盤收 ${nightLast.toLocaleString("zh-TW")}（較前一交易日日盤結算 ${nightPct >= 0 ? "+" : "−"}${Math.abs(nightPct).toFixed(2)}%）`,
      adjustment: Math.round(adj * 10) / 10,
      note: `${chips.nightSource ?? "夜盤行情"}（${chips.nightDate ?? ""}${chips.nightQuoteTime ? `，報價時間 ${chips.nightQuoteTime} 台北` : ""}，過期不計入）${chips.nightNote ? `；${chips.nightNote}` : ""}；夜盤每 +1% 加 3 點，上限 ±4 點`,
    });
  } else {
    signals.push({
      name: "台指期夜盤",
      value: "資料未取得",
      adjustment: 0,
      note: `${chips.nightNote ?? "夜盤來源暫時無回應"}，本次試算不計入`,
    });
  }

  // International indices: US majors overnight + KOSPI/Nikkei
  // early-session reference (see the INTL block above for sources
  // and disclosed weights). Freshness guard: the group's freshest
  // session must be within 6 calendar days of the TAIEX asOf date,
  // otherwise the signal is reported as not counted.
  try {
    const intl = market.intl;
    if (intl.length === 0) throw new Error("no intl data");
    const groups: Array<{
      group: "us" | "asia";
      name: string;
      perPct: number;
      cap: number;
      note: string;
    }> = [
      {
        group: "us",
        name: "美股隔夜（三大指數平均）",
        perPct: 2,
        cap: 5,
        note: "Yahoo Finance 美股大盤指數最新收盤；美股每 +1% 加 2 點，上限 ±5 點",
      },
      {
        group: "asia",
        name: "日韓早盤（KOSPI＋日經平均）",
        perPct: 1.5,
        cap: 4,
        note: "KOSPI 與日經 225 比台股早開盤；07:30 定案時為前一交易日收盤、21:30 初估為當日收盤、盤中試算為當日最新；每 +1% 加 1.5 點，上限 ±4 點",
      },
    ];
    for (const g of groups) {
      const latest = intlGroupLatest(intl, g.group);
      const freshest = latest.map((x) => x.day.date).sort().at(-1) ?? "";
      const fresh =
        freshest !== "" &&
        (new Date(`${last.date}T00:00:00Z`).getTime() -
          new Date(`${freshest}T00:00:00Z`).getTime()) /
          86400000 <=
          6;
      if (latest.length === 0 || !fresh) {
        signals.push({
          name: g.name,
          value: "資料未取得或已過時",
          adjustment: 0,
          note: "本次試算不計入",
        });
        continue;
      }
      const mean =
        latest.reduce((s, x) => s + x.day.changePct, 0) / latest.length;
      const adj = clamp(mean * g.perPct, -g.cap, g.cap);
      probability = clamp(probability + adj, 5, 95);
      signals.push({
        name: g.name,
        value: latest
          .map(
            (x) =>
              `${x.def.name} ${x.day.changePct >= 0 ? "+" : "−"}${Math.abs(x.day.changePct).toFixed(2)}%（${x.day.date}）`,
          )
          .join("、"),
        adjustment: Math.round(adj * 10) / 10,
        note: g.note,
      });
    }
  } catch {
    signals.push({
      name: "國際指數（美股＋日韓）",
      value: "資料未取得",
      adjustment: 0,
      note: "Yahoo Finance 來源暫時無回應，本次試算不計入",
    });
  }

  probability = Math.round(probability * 10) / 10;

  // Market statistics for the Today page tiles, from the same history:
  // latest session's total trade value + this week's index change
  // (vs the last session of the previous week).
  const marketStats: PredictionPreview["marketStats"] = (() => {
    const lastDay = history[history.length - 1];
    if (!lastDay) return null;
    const d = new Date(`${lastDay.date}T00:00:00`);
    const monday = new Date(d);
    monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const mondayIso = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
    let baseDay: IndexDay | null = null;
    for (const h of history) {
      if (h.date < mondayIso) baseDay = h;
      else break;
    }
    return {
      tradeValueYi: lastDay.valueYi,
      weekChangePoints:
        baseDay != null
          ? Math.round((lastDay.close - baseDay.close) * 100) / 100
          : null,
      weekChangePct:
        baseDay != null && baseDay.close > 0
          ? Math.round(((lastDay.close - baseDay.close) / baseDay.close) * 10000) / 100
          : null,
      weekBaseDate: baseDay?.date ?? null,
    };
  })();

  // Backtest: technical sub-model over the last 60 sessions.
  const btDays = 60;
  // techProbability works with the history available (base rate uses
  // up to the prior 100 sessions, fewer early on), so the backtest
  // only needs a modest warm-up window.
  const start = Math.max(25, history.length - btDays);
  let threeHits = 0;
  let threeTotal = 0;
  let binHits = 0;
  let binTotal = 0;
  let ctrlPrevHits = 0;
  let ctrlBaseHits = 0;
  let ctrlUpHits = 0;
  const last20: Array<{ date: string; outcome: "right" | "wrong" | "unclear" }> = [];
  const wrongList: Array<{
    date: string;
    probability: number;
    actualChangePct: number;
  }> = [];
  for (let i = start; i < history.length; i++) {
    const day = history[i];
    if (!day) continue;
    const p = techProbability(history, i - 1, sub);
    const call = callOfP(p, upT, downT);
    const actual = outcomeClass(day.changePct);
    const right = call === actual;
    threeTotal += 1;
    if (right) threeHits += 1;
    if (call !== "flat") {
      binTotal += 1;
      const signRight =
        (call === "up" && day.changePct > 0) ||
        (call === "down" && day.changePct < 0);
      if (signRight) binHits += 1;
    }
    const prev = history[i - 1];
    if (prev) {
      if (outcomeClass(prev.changePct) === actual) ctrlPrevHits += 1;
    }
    const baseCall = callOfP(
      upRatio(history.slice(Math.max(0, i - sub.baseWindow), i)),
      upT,
      downT,
    );
    if (baseCall === actual) ctrlBaseHits += 1;
    if (actual === "up") ctrlUpHits += 1;
    if (!right) {
      wrongList.push({
        date: day.date,
        probability: Math.round(p * 10) / 10,
        actualChangePct: day.changePct,
      });
    }
    last20.push({
      date: day.date,
      outcome: right ? "right" : call === "flat" || actual === "flat" ? "unclear" : "wrong",
    });
  }

  const result: PredictionPreview = {
    ok: true,
    message: "試算完成",
    asOf: last.date,
    probability,
    direction: callOfP(probability, upT, downT),
    signals,
    marketStats,
    backtest: {
      days: threeTotal,
      threeWayHits: threeHits,
      threeWayRate:
        threeTotal > 0 ? Math.round((threeHits / threeTotal) * 1000) / 10 : null,
      binaryHits: binHits,
      binaryTotal: binTotal,
      binaryRate:
        binTotal > 0 ? Math.round((binHits / binTotal) * 1000) / 10 : null,
      controlPrevRate:
        threeTotal > 0
          ? Math.round((ctrlPrevHits / threeTotal) * 1000) / 10
          : null,
      controlBaseRate:
        threeTotal > 0
          ? Math.round((ctrlBaseHits / threeTotal) * 1000) / 10
          : null,
      controlUpRate:
        threeTotal > 0
          ? Math.round((ctrlUpHits / threeTotal) * 1000) / 10
          : null,
      last20: last20.slice(-20),
      wrongList: wrongList.slice(-12).reverse(),
    },
  };
  previewCache.set(result, previewKey);
  return result;
}
