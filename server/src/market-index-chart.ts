import { type Ctx } from "./runtime";
import { type IndexChartOut } from "./shared-focus-market";
import { fetchIndexHistory } from "./market-index-history";
import { type IndexDay } from "./shared-model-params";
import { fetchIndexOhlcWindow } from "./shared-backtest-model";
import { computeIndicatorSeries, smaArray, type IndexOhlcDay } from "./shared-prediction-engine";
import { latestQuoteBySymbol, round2 } from "./shared-market-runtime";

export async function loadIndexChart(ctx: Ctx): Promise<IndexChartOut> {
  const history = await fetchIndexHistory(16).catch(
    () => [] as IndexDay[],
  );
  if (history.length === 0) {
    return {
      ok: false,
      message: "大盤走勢資料暫時無法取得（證交所 FMTQIK 無回應）。",
      asOf: null,
      bars: [],
    };
  }
  const firstDay = history[0];
  const lastDay = history[history.length - 1];
  if (!firstDay || !lastDay) {
    return { ok: false, message: "大盤走勢資料不足。", asOf: null, bars: [] };
  }
  const ohlcDays = await fetchIndexOhlcWindow(
    ctx,
    firstDay.date,
    lastDay.date,
  ).catch(() => [] as IndexOhlcDay[]);
  const ohlcByDate = new Map(ohlcDays.map((d) => [d.date, d]));

  type RawBar = {
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    changePct: number | null;
    volumeYi: number | null;
  };
  const raw: RawBar[] = history.map((d) => {
    const o = ohlcByDate.get(d.date);
    return {
      date: d.date,
      open: o?.open ?? d.close,
      high: o?.high ?? d.close,
      low: o?.low ?? d.close,
      close: d.close,
      changePct: d.changePct,
      volumeYi: d.valueYi,
    };
  });

  // Append today's live bar from the MIS t00 quote when it is newer
  // than the last completed FMTQIK session (same rule as focus).
  try {
    const quotes = await latestQuoteBySymbol(ctx);
    const q = quotes.get("t00");
    const lastRaw = raw[raw.length - 1];
    if (
      q &&
      q.latest != null &&
      q.tradeDate &&
      lastRaw &&
      lastRaw.date < q.tradeDate
    ) {
      raw.push({
        date: q.tradeDate,
        open: q.open ?? q.latest,
        high: q.high ?? q.latest,
        low: q.low ?? q.latest,
        close: q.latest,
        changePct: q.changePct,
        volumeYi: null,
      });
    }
  } catch {
    // The completed-session series stands on its own.
  }

  const closes = raw.map((b) => b.close);
  const ma5Arr = smaArray(closes, 5);
  const ma10Arr = smaArray(closes, 10);
  const ma20Arr = smaArray(closes, 20);
  const ma60Arr = smaArray(closes, 60);
  const { sets } = computeIndicatorSeries(closes);
  const r2n = (v: number | null | undefined) =>
    v != null && Number.isFinite(v) ? round2(v) : null;
  const bars = raw.map((b, i) => {
    const s = sets[i] ?? null;
    return {
      ...b,
      ma5: r2n(ma5Arr[i]),
      ma10: r2n(ma10Arr[i]),
      ma20: r2n(ma20Arr[i]),
      ma60: r2n(ma60Arr[i]),
      k: s ? round2(s.k) : null,
      d: s ? round2(s.d) : null,
      rsi: s ? round2(s.rsi) : null,
      dif: s ? round2(s.dif) : null,
      dea: s ? round2(s.dea) : null,
      hist: s ? round2(s.hist) : null,
    };
  });
  return {
    ok: bars.length > 0,
    message: bars.length > 0 ? "大盤走勢已更新" : "大盤走勢資料不足。",
    asOf: bars[bars.length - 1]?.date ?? null,
    bars,
  };
}
