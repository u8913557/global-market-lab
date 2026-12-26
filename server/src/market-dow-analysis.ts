import { isoAddDays } from "./shared-etf-history";
import { type IndexDay, tzNowParts } from "./shared-model-params";
import { ensureYahooDailyBars } from "./market-daily-bars";
import { latestQuoteBySymbol, round2 } from "./shared-market-runtime";
import {
  dowConfirmIndexOut,
  dowLayer,
  dowPairCache,
  toDowLayerOut,
  type DowConfirmSeries,
  type DowDirection,
  type DowPivot,
  type DowTheoryOut,
  zigzagPivots,
} from "./shared-focus-market";
import { INTL_CACHE_MS } from "./shared-international";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import { type Ctx, z } from "./runtime";
import { fetchIndexHistory } from "./market-index-history";
import { smaArray } from "./shared-prediction-engine";

async function fetchDowPairSeries(
  yahoo: string,
): Promise<Array<{ date: string; close: number }> | null> {
  try {
    const fromIso = isoAddDays(tzNowParts("America/New_York").date, -740);
    const { bars } = await ensureYahooDailyBars(
      yahoo,
      "America/New_York",
      fromIso,
    );
    const days = bars.map((b) => ({ date: b.date, close: round2(b.close) }));
    return days.length >= 60 ? days : null;
  } catch {
    return null;
  }
}

async function loadDowConfirmation(): Promise<DowTheoryOut["confirmation"]> {
  if (!dowPairCache.current || Date.now() - dowPairCache.current.at >= INTL_CACHE_MS) {
    const [industrial, transportation, semiconductor, nasdaq] =
      await Promise.all([
        fetchDowPairSeries("%5EDJI"),
        fetchDowPairSeries("%5EDJT"),
        fetchDowPairSeries("%5ESOX"),
        fetchDowPairSeries("%5EIXIC"),
      ]);
    // Merge per series: a failed fetch keeps that index's previous
    // series instead of blanking it, and only a complete refresh
    // (or the very first attempt) advances the cache clock, so a
    // partial failure retries on the next load.
    const merged = {
      data: industrial ?? dowPairCache.current?.data ?? null,
      trans: transportation ?? dowPairCache.current?.trans ?? null,
      sox: semiconductor ?? dowPairCache.current?.sox ?? null,
      nasdaq: nasdaq ?? dowPairCache.current?.nasdaq ?? null,
    };
    const complete =
      industrial != null &&
      transportation != null &&
      semiconductor != null &&
      nasdaq != null;
    dowPairCache.current = {
      at: complete || !dowPairCache.current ? Date.now() : dowPairCache.current.at,
      ...merged,
    };
  }
  // Latest-close overlay from the shared market snapshot: 道瓊工業/
  // 費半/那斯達克 displayed closes are the 國際指數 card's closes,
  // even when this 2-year series cache is older than the snapshot.
  // （道瓊運輸 has no intl-card leg and stays series-only.)
  const shared = await loadSharedMarketSnapshot().catch(() => null);
  const overlay = (
    days: DowConfirmSeries,
    intlKey: string,
  ): DowConfirmSeries => {
    if (!days || days.length === 0 || !shared) return days;
    const d = shared.intl.find((i) => i.def.key === intlKey);
    const day = d?.days[d.days.length - 1];
    const last = days[days.length - 1];
    if (!day || !last || day.date < last.date) return days;
    if (day.date === last.date) {
      return [...days.slice(0, -1), { date: day.date, close: day.close }];
    }
    return [...days, { date: day.date, close: day.close }];
  };
  const dowSeries = {
    data: overlay(dowPairCache.current.data, "dji"),
    trans: dowPairCache.current.trans,
    sox: overlay(dowPairCache.current.sox, "sox"),
    nasdaq: overlay(dowPairCache.current.nasdaq, "ixic"),
  };
  const summarize = (
    days: DowConfirmSeries,
  ): z.infer<typeof dowConfirmIndexOut> | null => {
    if (!days || days.length === 0) return null;
    const last = days[days.length - 1];
    if (!last) return null;
    const year = days.slice(-252);
    let high52 = year[0] ?? last;
    for (const d of year) if (high52 && d.close > high52.close) high52 = d;
    const pivots = zigzagPivots(days, 5);
    const layer = dowLayer(pivots, last.close, days.length - 1);
    return {
      close: last.close,
      date: last.date,
      direction: layer.direction,
      label: layer.label,
      structure: layer.structure,
      high52: high52?.close ?? 0,
      high52Date: high52?.date ?? "",
      distFromHighPct:
        high52 && high52.close > 0
          ? round2(((last.close - high52.close) / high52.close) * 100)
          : 0,
    };
  };
  const industrial = summarize(dowSeries.data);
  const transportation = summarize(dowSeries.trans);
  const semiconductor = summarize(dowSeries.sox);
  const nasdaq = summarize(dowSeries.nasdaq);
  const named: Array<{
    name: string;
    v: z.infer<typeof dowConfirmIndexOut> | null;
  }> = [
    { name: "道瓊工業", v: industrial },
    { name: "道瓊運輸", v: transportation },
    { name: "費城半導體", v: semiconductor },
    { name: "那斯達克", v: nasdaq },
  ];
  const available = named.filter(
    (x): x is { name: string; v: z.infer<typeof dowConfirmIndexOut> } =>
      x.v != null,
  );
  if (available.length === 0) return null;

  // The classic Dow pair keeps its own verdict; 費城半導體／那斯達克
  // are a tech-side cross-check reported beside it, never folded
  // into the original 相互驗證 claim.
  const parts: string[] = [];
  if (industrial && transportation) {
    if (industrial.direction === "up" && transportation.direction === "up") {
      parts.push(
        "工業與運輸同為多頭結構（頭頭高、底底高），依道氏理論屬相互驗證，美股主要趨勢訊號較扎實",
      );
    } else if (
      industrial.direction === "down" &&
      transportation.direction === "down"
    ) {
      parts.push(
        "工業與運輸同為空頭結構（頭頭低、底底低），依道氏理論屬相互驗證，美股主要趨勢偏空訊號較扎實",
      );
    } else {
      parts.push(
        `工業指數${industrial.label}、運輸指數${transportation.label}，兩者未同向，依道氏理論訊號尚未相互驗證，趨勢判斷宜保守`,
      );
    }
  } else {
    parts.push("道瓊工業／運輸資料未齊，原版相互驗證待更新");
  }
  const tech = [
    semiconductor ? `費城半導體${semiconductor.label}` : null,
    nasdaq ? `那斯達克${nasdaq.label}` : null,
  ].filter((x): x is string => x != null);
  if (tech.length > 0) {
    const techDirs = [semiconductor, nasdaq]
      .filter((v): v is z.infer<typeof dowConfirmIndexOut> => v != null)
      .map((v) => v.direction);
    const pairDir =
      industrial && transportation &&
      industrial.direction === transportation.direction &&
      industrial.direction !== "range"
        ? industrial.direction
        : null;
    let techNote = `科技側延伸驗證：${tech.join("、")}`;
    if (pairDir && techDirs.every((d) => d === pairDir)) {
      techNote +=
        pairDir === "up"
          ? "，與工業／運輸同向偏多，半導體與科技股同步確認多頭"
          : "，與工業／運輸同向偏空，半導體與科技股同步確認空頭";
    } else if (pairDir && techDirs.some((d) => d !== pairDir && d !== "range")) {
      techNote += "，與工業／運輸方向不一致，科技側未跟上，訊號打折";
    } else if (!pairDir && techDirs.every((d) => d === techDirs[0])) {
      techNote +=
        techDirs[0] === "up"
          ? "，科技側同向偏多"
          : techDirs[0] === "down"
            ? "，科技側同向偏空"
            : "，科技側盤整未明";
    }
    parts.push(techNote);
  }
  const missing = named.filter((x) => x.v == null).map((x) => x.name);
  if (missing.length > 0) {
    parts.push(`${missing.join("、")}資料暫時無法取得，該指數未計入`);
  }
  return {
    industrial,
    transportation,
    semiconductor,
    nasdaq,
    verdict: `${parts.join("；")}。`,
  };
}

export async function loadDowTheory(ctx: Ctx): Promise<DowTheoryOut> {
  const empty: DowTheoryOut = {
    ok: false,
    message: "大盤歷史資料暫時無法取得（證交所 FMTQIK 無回應）。",
    asOf: null,
    sessions: 0,
    close: null,
    changePct: null,
    live: false,
    primary: null,
    secondary: null,
    minor: null,
    stage: null,
    volume: null,
    levels: [],
    rule123: null,
    confirmation: null,
    chart: [],
    primaryPivots: [],
    secondaryPivots: [],
  };
  const history = await fetchIndexHistory(25).catch(() => [] as IndexDay[]);
  if (history.length < 120) {
    return {
      ...empty,
      message:
        history.length === 0
          ? empty.message
          : "大盤歷史資料不足（需要至少約半年交易日），暫時無法判定。",
    };
  }
  type Day = { date: string; close: number; changePct: number; valueYi: number | null };
  const days: Day[] = history.map((d) => ({ ...d }));
  let live = false;
  try {
    const quotes = await latestQuoteBySymbol(ctx);
    const q = quotes.get("t00");
    const lastRaw = days[days.length - 1];
    if (q && q.latest != null && q.tradeDate && lastRaw && lastRaw.date < q.tradeDate) {
      days.push({
        date: q.tradeDate,
        close: q.latest,
        changePct: q.changePct ?? 0,
        valueYi: null,
      });
      live = true;
    }
  } catch {
    // Completed-session series stands on its own.
  }
  const last = days[days.length - 1];
  if (!last) return empty;
  const lastIdx = days.length - 1;
  const closes = days.map((d) => d.close);
  const ma5Arr = smaArray(closes, 5);
  const ma10Arr = smaArray(closes, 10);
  const ma60Arr = smaArray(closes, 60);
  const ma200Arr = smaArray(closes, 200);
  const ma200 = ma200Arr[lastIdx] ?? null;

  const primaryPivots = zigzagPivots(days, 8);
  const secondaryPivots = zigzagPivots(days, 3.5);
  const primary = dowLayer(primaryPivots, last.close, lastIdx);
  const secondary = dowLayer(secondaryPivots, last.close, lastIdx);

  // 小型趨勢： last 5/10 sessions + price vs MA5/MA10.
  const chg = (n: number) => {
    const base = closes[lastIdx - n];
    return base != null && base > 0
      ? round2(((last.close - base) / base) * 100)
      : null;
  };
  const chg5 = chg(5);
  const chg10 = chg(10);
  const ma5 = ma5Arr[lastIdx] ?? null;
  const ma10 = ma10Arr[lastIdx] ?? null;
  let minorScore = 0;
  if (chg5 != null) minorScore += chg5 > 0.3 ? 1 : chg5 < -0.3 ? -1 : 0;
  if (chg10 != null) minorScore += chg10 > 0.3 ? 1 : chg10 < -0.3 ? -1 : 0;
  if (ma5 != null) minorScore += last.close > ma5 ? 1 : -1;
  if (ma10 != null) minorScore += last.close > ma10 ? 1 : -1;
  const minorDirection: DowDirection =
    minorScore >= 2 ? "up" : minorScore <= -2 ? "down" : "range";
  const minor = {
    direction: minorDirection,
    label:
      minorDirection === "up"
        ? "偏多"
        : minorDirection === "down"
          ? "偏空"
          : "中性",
    chg5,
    chg10,
    ma5: ma5 != null ? round2(ma5) : null,
    ma10: ma10 != null ? round2(ma10) : null,
    note: `近 5 日 ${chg5 != null ? `${chg5 > 0 ? "+" : ""}${chg5}%` : "—"}、近 10 日 ${chg10 != null ? `${chg10 > 0 ? "+" : ""}${chg10}%` : "—"}，收盤${ma5 != null ? (last.close > ma5 ? "在" : "跌破") : ""} 5 日線${ma10 != null ? `、${last.close > ma10 ? "在" : "跌破"} 10 日線` : ""}。小型趨勢雜訊多，道氏理論不以它改變主要方向。`,
  };

  // Volume （成交金額）: 20-session average vs prior 60, up vs down days.
  const valued = days.filter((d) => d.valueYi != null);
  const avg = (xs: number[]) =>
    xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  const last20 = valued.slice(-20);
  const prior60 = valued.slice(-80, -20);
  const avg20 = avg(last20.map((d) => d.valueYi ?? 0));
  const avgPrior60 = avg(prior60.map((d) => d.valueYi ?? 0));
  const upDayAvg = avg(
    last20.filter((d) => d.changePct > 0).map((d) => d.valueYi ?? 0),
  );
  const downDayAvg = avg(
    last20.filter((d) => d.changePct < 0).map((d) => d.valueYi ?? 0),
  );
  const volTrendPct =
    avg20 != null && avgPrior60 != null && avgPrior60 > 0
      ? round2(((avg20 - avgPrior60) / avgPrior60) * 100)
      : null;
  const upDownRatio =
    upDayAvg != null && downDayAvg != null && downDayAvg > 0
      ? round2(upDayAvg / downDayAvg)
      : null;
  let volVerdict: string;
  if (upDownRatio == null) {
    volVerdict = "成交金額資料不足，量能驗證待更新。";
  } else if (primary.direction === "up") {
    volVerdict =
      upDownRatio >= 1.05
        ? "主要趨勢多頭，且近 20 日上漲日平均成交金額大於下跌日，量能順勢，屬成交量驗證趨勢。"
        : upDownRatio <= 0.95
          ? "主要趨勢多頭，但近 20 日下跌日平均成交金額大於上漲日，量價略有背離，追高宜留意。"
          : "主要趨勢多頭，近 20 日漲跌日成交金額接近，量能中性，未明顯驗證也未背離。";
  } else if (primary.direction === "down") {
    volVerdict =
      upDownRatio <= 0.95
        ? "主要趨勢空頭，且近 20 日下跌日平均成交金額大於上漲日，量能順勢向下，屬成交量驗證趨勢。"
        : upDownRatio >= 1.05
          ? "主要趨勢空頭，但近 20 日上漲日平均成交金額大於下跌日，低檔買盤量能浮現，留意是否築底。"
          : "主要趨勢空頭，近 20 日漲跌日成交金額接近，量能中性。";
  } else {
    volVerdict = "主要趨勢未明，量能僅供參考，等方向突破後再看量是否跟上。";
  }
  const volume = {
    avg20Yi: avg20 != null ? round2(avg20) : null,
    avgPrior60Yi: avgPrior60 != null ? round2(avgPrior60) : null,
    trendPct: volTrendPct,
    upDayAvgYi: upDayAvg != null ? round2(upDayAvg) : null,
    downDayAvgYi: downDayAvg != null ? round2(downDayAvg) : null,
    upDownRatio,
    verdict: volVerdict,
  };

  // Stage heuristic on the primary trend.
  const range2y = days.slice(-504);
  const hi2y = Math.max(...range2y.map((d) => d.close));
  const lo2y = Math.min(...range2y.map((d) => d.close));
  const rangePos =
    hi2y > lo2y ? ((last.close - lo2y) / (hi2y - lo2y)) * 100 : 50;
  const devMa200Pct =
    ma200 != null && ma200 > 0
      ? round2(((last.close - ma200) / ma200) * 100)
      : null;
  // Trend start: walk primary pivots back while the HH/HL (or LH/LL)
  // run holds; the start is the extreme pivot that began the run.
  let trendStart: DowPivot | null = null;
  if (primary.direction !== "range") {
    const wantLow = primary.direction === "up";
    let runStart: DowPivot | null = null;
    for (let i = primaryPivots.length - 1; i >= 0; i--) {
      const p = primaryPivots[i];
      if (!p) continue;
      if ((p.kind === "low") === wantLow) {
        if (runStart == null) {
          runStart = p;
        } else if (wantLow ? p.close < runStart.close : p.close > runStart.close) {
          runStart = p;
        } else {
          break;
        }
      }
    }
    trendStart = runStart;
  }
  const trendSessions = trendStart ? lastIdx - trendStart.idx : null;
  const trendMovePct =
    trendStart && trendStart.close > 0
      ? round2(((last.close - trendStart.close) / trendStart.close) * 100)
      : null;
  let stage: DowTheoryOut["stage"] = null;
  if (primary.direction === "range") {
    stage = {
      name: "盤整（方向未明）",
      score: 0,
      reasons: [
        `主要轉折結構為「${primary.structure}」，未形成頭頭高底底高或頭頭低底底低，依道氏理論先視為盤整，等突破箱型上下緣再定方向。`,
      ],
      trendStartDate: null,
      trendSessions: null,
      trendMovePct: null,
    };
  } else {
    const up = primary.direction === "up";
    const move = Math.abs(trendMovePct ?? 0);
    let score = 0;
    const reasons: string[] = [];
    if (move >= 60) score += 2;
    else if (move >= 35) score += 1;
    reasons.push(
      `自主要趨勢起點${trendStart ? `（${trendStart.date}，${trendStart.close.toLocaleString("zh-TW")} 點）` : ""}以來${up ? "上漲" : "下跌"} ${move}%${trendSessions != null ? `，歷時 ${trendSessions} 個交易日` : ""}。`,
    );
    if (trendSessions != null && trendSessions >= 250) score += 1;
    if (up ? rangePos >= 90 : rangePos <= 10) score += 1;
    reasons.push(
      `目前位於近兩年區間的 ${round2(rangePos)}% 位置（兩年高 ${round2(hi2y).toLocaleString("zh-TW")}、低 ${round2(lo2y).toLocaleString("zh-TW")}）。`,
    );
    if (devMa200Pct != null && (up ? devMa200Pct >= 15 : devMa200Pct <= -15)) {
      score += 1;
    }
    if (devMa200Pct != null) {
      reasons.push(
        `收盤距 200 日線 ${devMa200Pct > 0 ? "+" : ""}${devMa200Pct}%${Math.abs(devMa200Pct) >= 15 ? "，乖離偏大，屬情緒較熱的訊號" : ""}。`,
      );
    }
    if (volTrendPct != null && volTrendPct >= 15) score += 1;
    if (volTrendPct != null) {
      reasons.push(
        `近 20 日平均成交金額較前 60 日 ${volTrendPct > 0 ? "+" : ""}${volTrendPct}%${volTrendPct >= 15 ? "，量能明顯放大" : volTrendPct <= -15 ? "，量能明顯萎縮" : ""}。`,
      );
    }
    let name: string;
    if (up) {
      name =
        move < 15 && (trendSessions ?? 0) < 60
          ? "累積階段"
          : score >= 4
            ? "分配／過度階段"
            : score <= 1
              ? "累積階段"
              : "大眾參與階段";
    } else {
      name =
        move < 12 && (trendSessions ?? 0) < 60
          ? "初跌（分配）階段"
          : score >= 4
            ? "築底（絕望）階段"
            : score <= 1
              ? "初跌（分配）階段"
              : "恐慌下跌階段";
    }
    stage = {
      name,
      score,
      reasons,
      trendStartDate: trendStart?.date ?? null,
      trendSessions,
      trendMovePct,
    };
  }

  // Key levels.
  const year = days.slice(-252);
  let high52 = year[0] ?? last;
  let low52 = year[0] ?? last;
  for (const d of year) {
    if (d.close > high52.close) high52 = d;
    if (d.close < low52.close) low52 = d;
  }
  const level = (label: string, value: number, date: string | null) => ({
    label,
    value: round2(value),
    date,
    distPct: round2(((last.close - value) / value) * 100),
  });
  const levels: DowTheoryOut["levels"] = [];
  if (secondary.lastHigh) {
    levels.push(
      level(
        `次級前高${secondary.lastHigh.confirmed ? "" : "（進行中）"}`,
        secondary.lastHigh.close,
        secondary.lastHigh.date,
      ),
    );
  }
  if (secondary.lastLow) {
    levels.push(
      level(
        `次級前低${secondary.lastLow.confirmed ? "" : "（進行中）"}`,
        secondary.lastLow.close,
        secondary.lastLow.date,
      ),
    );
  }
  if (primary.lastHigh) {
    levels.push(
      level(
        `主要前高${primary.lastHigh.confirmed ? "" : "（進行中）"}`,
        primary.lastHigh.close,
        primary.lastHigh.date,
      ),
    );
  }
  if (primary.lastLow) {
    levels.push(
      level(
        `主要前低${primary.lastLow.confirmed ? "" : "（進行中）"}`,
        primary.lastLow.close,
        primary.lastLow.date,
      ),
    );
  }
  levels.push(level("52 週高點", high52.close, high52.date));
  levels.push(level("52 週低點", low52.close, low52.date));
  if (ma200 != null) levels.push(level("200 日線", ma200, null));

  // 123 法則 reversal watch on the secondary structure.
  let rule123: DowTheoryOut["rule123"] = null;
  if (primary.direction === "up") {
    const lhSec =
      secondary.lastHigh != null &&
      secondary.prevHigh != null &&
      secondary.lastHigh.close < secondary.prevHigh.close;
    const brokeSecLow =
      secondary.lastLow != null && last.close < secondary.lastLow.close;
    rule123 = {
      title: "123 法則・多頭反轉觀察",
      steps: [
        {
          label: "1. 次級高點不再創新高（頭頭低）",
          done: lhSec,
          note: lhSec
            ? `最近次級高點 ${secondary.lastHigh?.close.toLocaleString("zh-TW")} 低於前高 ${secondary.prevHigh?.close.toLocaleString("zh-TW")}。`
            : "次級高點仍在墊高，尚未出現頭頭低。",
        },
        {
          label: "2. 跌破前一個次級低點",
          done: brokeSecLow,
          note: brokeSecLow
            ? `收盤已跌破次級前低 ${secondary.lastLow?.close.toLocaleString("zh-TW")}。`
            : `次級前低 ${secondary.lastLow?.close.toLocaleString("zh-TW") ?? "—"} 尚未跌破，回檔未破前低，多頭結構未壞。`,
        },
        {
          label: "3. 反彈未過前高再轉弱",
          done: lhSec && brokeSecLow,
          note:
            lhSec && brokeSecLow
              ? "前兩步已成立，反彈若未過前高又轉弱，123 反轉確認。"
              : "前兩步未齊，第三步尚未啟動。",
        },
      ],
      verdict:
        lhSec && brokeSecLow
          ? "123 法則前兩步成立，主要多頭有轉弱疑慮，等反彈確認。"
          : "123 法則未成立，主要多頭依道氏理論視為延續，直到明確反轉訊號出現。",
    };
  } else if (primary.direction === "down") {
    const hlSec =
      secondary.lastLow != null &&
      secondary.prevLow != null &&
      secondary.lastLow.close > secondary.prevLow.close;
    const brokeSecHigh =
      secondary.lastHigh != null && last.close > secondary.lastHigh.close;
    rule123 = {
      title: "123 法則・空頭反轉觀察",
      steps: [
        {
          label: "1. 次級低點不再創新低（底底高）",
          done: hlSec,
          note: hlSec
            ? `最近次級低點 ${secondary.lastLow?.close.toLocaleString("zh-TW")} 高於前低 ${secondary.prevLow?.close.toLocaleString("zh-TW")}。`
            : "次級低點仍在下移，尚未出現底底高。",
        },
        {
          label: "2. 突破前一個次級高點",
          done: brokeSecHigh,
          note: brokeSecHigh
            ? `收盤已突破次級前高 ${secondary.lastHigh?.close.toLocaleString("zh-TW")}。`
            : `次級前高 ${secondary.lastHigh?.close.toLocaleString("zh-TW") ?? "—"} 尚未突破，反彈未過前高，空頭結構未壞。`,
        },
        {
          label: "3. 回檔未破前低再轉強",
          done: hlSec && brokeSecHigh,
          note:
            hlSec && brokeSecHigh
              ? "前兩步已成立，回檔若未破前低又轉強，123 反轉確認。"
              : "前兩步未齊，第三步尚未啟動。",
        },
      ],
      verdict:
        hlSec && brokeSecHigh
          ? "123 法則前兩步成立，主要空頭有轉強疑慮，等回檔確認。"
          : "123 法則未成立，主要空頭依道氏理論視為延續，直到明確反轉訊號出現。",
    };
  } else {
    // Box edges are the last CONFIRMED secondary pivots — an
    // in-progress extreme sits at the latest close and can never be
    // "broken" by it.
    const boxHigh =
      secondary.lastHigh?.confirmed ? secondary.lastHigh : secondary.prevHigh;
    const boxLow =
      secondary.lastLow?.confirmed ? secondary.lastLow : secondary.prevLow;
    const brokeUp = boxHigh != null && last.close > boxHigh.close;
    const brokeDown = boxLow != null && last.close < boxLow.close;
    rule123 = {
      title: "箱型盤整突破觀察",
      steps: [
        {
          label: "突破次級前高（箱型上緣）",
          done: brokeUp,
          note: brokeUp
            ? `收盤已站上次級前高 ${boxHigh?.close.toLocaleString("zh-TW")}，向上突破成立，等主要結構轉為頭頭高底底高確認。`
            : `次級前高 ${boxHigh?.close.toLocaleString("zh-TW") ?? "—"}，收盤站上才算向上突破。`,
        },
        {
          label: "跌破次級前低（箱型下緣）",
          done: brokeDown,
          note: brokeDown
            ? `收盤已跌破次級前低 ${boxLow?.close.toLocaleString("zh-TW")}，向下突破成立，等主要結構轉為頭頭低底底低確認。`
            : `次級前低 ${boxLow?.close.toLocaleString("zh-TW") ?? "—"}，收盤跌破才算向下突破。`,
        },
      ],
      verdict: brokeDown
        ? "主要趨勢盤整中，但次級已向下突破箱型下緣，偏空警戒；等主要低點也跌破前低，才確認轉空。"
        : brokeUp
          ? "主要趨勢盤整中，但次級已向上突破箱型上緣，偏多觀察；等主要高點也突破前高，才確認轉多。"
          : "主要趨勢盤整中，等收盤突破箱型上下緣再定方向，避免在箱型內反覆進出。",
    };
  }

  const confirmation = await loadDowConfirmation().catch(() => null);

  const chart = days.map((d, i) => ({
    date: d.date,
    close: round2(d.close),
    ma60: ma60Arr[i] != null ? round2(ma60Arr[i] as number) : null,
    ma200: ma200Arr[i] != null ? round2(ma200Arr[i] as number) : null,
  }));
  const pivotOut = (p: DowPivot) => ({
    date: p.date,
    close: p.close,
    kind: p.kind,
    confirmed: p.confirmed,
  });

  return {
    ok: true,
    message: `道氏理論判定已更新（加權指數 ${days.length} 個交易日）`,
    asOf: last.date,
    sessions: days.length,
    close: round2(last.close),
    changePct: round2(last.changePct),
    live,
    primary: toDowLayerOut(primary),
    secondary: toDowLayerOut(secondary),
    minor,
    stage,
    volume,
    levels,
    rule123,
    confirmation,
    chart,
    primaryPivots: primaryPivots.map(pivotOut),
    secondaryPivots: secondaryPivots.map(pivotOut),
  };
}
