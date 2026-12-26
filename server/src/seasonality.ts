import {type Ctx,z} from "./runtime";
import {NAME_BY_SYMBOL,OTC_SYMBOLS,WATCHLIST_STOCKS,dlGet,dlIsFresh,dlParse,dlPut,fetchJson,taipeiNowParts} from "./shared-market-runtime";
import {fetchIndexOhlcWindow} from "./shared-backtest-model";
import {cacheGet,cacheSet,normalizeYahooTicker,tzDateIso} from "./shared-international";
// --- Seasonality analysis ---------------------------------------------------
// Monthly seasonality for the TAIEX and the watchlist stocks: per-
// calendar-month return statistics over complete years, plus an
// exhaustive search for the "hold only in these months" combination
// with the highest compounded return at each round-trip count
// (1 / 2 / 3 blocks of consecutive months per year; a block wraps the
// year boundary, so Nov–Feb counts as one round trip). Months outside
// the combination earn 0% (cash), no fees — the same zero-fee
// convention as the mantra ledger, disclosed on the page together
// with the overfitting warning.
// Sources: TAIEX month-end closes come from the durable index_history
// cache (TWSE MI_5MINS_HIST, 1999→) with Yahoo Finance ^TWII monthly
// bars filling any months the cache is missing (the TWSE tables fail
// intermittently); per-stock month closes come from Yahoo Finance
// monthly bars (adjclose — dividend/split-adjusted — falling back to
// close), one request per symbol, cached in memory for 12 hours. The
// current, still-incomplete month is excluded. Yahoo's monthly bars
// are not split-consistent across their whole history (0050, below),
// so every fetched series passes through repairMonthlyScaleBreaks
// before any return is computed from it.

type MonthClose = { ym: string; close: number };

type YahooMonthly = { months: MonthClose[]; repairNotes: string[] };

// Yahoo's monthly bars carry a scale seam where a later split was
// applied to only part of the history: 0050's series switches scale
// at 2014-01 — bars before it were never adjusted for the 2025 1:4
// split, bars from it on were (verified 2026-12-01 against TWSE
// STOCK_DAY: the 2014-02 month-end raw close is NT$58.30, exactly
// Yahoo's 14.575 × 4; the 2014-01 seam ratio is 0.2453, which
// fabricated a −75.47% month that poisoned every January statistic,
// the buy-and-hold total and the combination search). Repair rule: a
// month-over-month jump beyond ±40% whose implied factor snaps to a
// whole number (2–10, within 5%) and whose new level persists (the
// following month does not jump back by the same factor) is a scale
// seam, not a market move — rescale every earlier month by the
// snapped factor so all returns are computed on one scale. Genuine
// crash / rally months never snap to a whole-number factor (checked
// across the whole watchlist on 2026-12-01: the worst genuine months,
// e.g. 2891 2008-10 −44.8% and 2317 2000-01 −46.8%, sit 6–20% away
// from any integer factor) and are left untouched. Each repair is
// reported in repairNotes and disclosed on the page via sourceNote.
function repairMonthlyScaleBreaks(input: MonthClose[]): YahooMonthly {
  const months = input.map((m) => ({ ...m }));
  const notes: string[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    if (!prev || !cur || prev.close <= 0 || cur.close <= 0) continue;
    const ratio = cur.close / prev.close;
    if (Math.abs(ratio - 1) <= 0.4) continue;
    const k = ratio > 1 ? ratio : 1 / ratio;
    const snapped = Math.round(k);
    if (snapped < 2 || snapped > 10) continue;
    if (Math.abs(k - snapped) / snapped > 0.05) continue;
    const next = months[i + 1];
    if (next && next.close > 0) {
      const back = next.close / cur.close;
      if (Math.abs(back - 1) > 0.4) {
        const kb = back > 1 ? back : 1 / back;
        if (Math.abs(kb - snapped) / snapped <= 0.05) continue;
      }
    }
    const mult = ratio > 1 ? snapped : 1 / snapped;
    for (let j = 0; j < i; j++) {
      const m = months[j];
      if (m) m.close *= mult;
    }
    notes.push(
      `資料校正：Yahoo 月線在 ${cur.ym} 前後有約 ${snapped} 倍的尺度斷點（分割調整不一致），${cur.ym} 之前的月收盤已換算至同一尺度`,
    );
  }
  return { months, repairNotes: notes };
}

const yahooMonthlyCache = new Map<
  string,
  { at: number; data: YahooMonthly }
>();
const YAHOO_MONTHLY_CACHE_MS = 12 * 60 * 60 * 1000;

async function fetchYahooMonthlyCloses(
  symbol: string,
): Promise<YahooMonthly> {
  const suffix = OTC_SYMBOLS.has(symbol) ? "TWO" : "TW";
  return fetchYahooMonthlyByTicker(`${symbol}.${suffix}`, symbol);
}

async function fetchYahooMonthlyByTicker(
  ticker: string,
  cacheKey: string,
): Promise<YahooMonthly> {
  const hit = cacheGet(yahooMonthlyCache, cacheKey);
  if (hit && Date.now() - hit.at < YAHOO_MONTHLY_CACHE_MS) return hit.data;
  // Stored raw month closes (2026-12-23 入庫）: repair runs at read
  // time, never stored. Completed months are final; the check
  // window is 12 h while the newest complete month is missing and
  // 7 days once stored through last month (adjclose restatement
  // after a dividend is picked up on that weekly recheck).
  const key = `yahoo-monthly:${normalizeYahooTicker(ticker)}`;
  const storedRow = await dlGet(key);
  const storedRaw = dlParse<MonthClose[]>(storedRow);
  if (storedRaw && storedRaw.length > 0 && dlIsFresh(storedRow)) {
    const data = repairMonthlyScaleBreaks(storedRaw);
    cacheSet(yahooMonthlyCache, cacheKey, { at: Date.now(), data }, 200);
    return data;
  }
  let rawMonths: MonthClose[];
  try {
    const payload = (await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=max&interval=1mo`,
      20000,
    )) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{ close?: Array<number | null> }>;
            adjclose?: Array<{ adjclose?: Array<number | null> }>;
          };
        }>;
      };
    };
    const result = payload.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    const adjs = result?.indicators?.adjclose?.[0]?.adjclose ?? [];
    const nowYm = taipeiNowParts().today.slice(0, 7);
    const byYm = new Map<string, number>();
    for (let i = 0; i < stamps.length; i++) {
      const ts = stamps[i];
      if (ts == null) continue;
      const adj = adjs[i];
      const raw = closes[i];
      const close =
        adj != null && Number.isFinite(adj) && adj > 0
          ? adj
          : raw != null && Number.isFinite(raw) && raw > 0
            ? raw
            : null;
      if (close == null) continue;
      const ym = tzDateIso(ts, "Asia/Taipei").slice(0, 7);
      if (ym >= nowYm) continue; // the current month has not ended yet
      byYm.set(ym, close);
    }
    rawMonths = [...byYm.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([ym, close]) => ({ ym, close }));
    if (rawMonths.length === 0 && storedRaw && storedRaw.length > 0) {
      rawMonths = storedRaw;
    }
  } catch (err) {
    if (storedRaw && storedRaw.length > 0) {
      const data = repairMonthlyScaleBreaks(storedRaw);
      cacheSet(yahooMonthlyCache, cacheKey, { at: Date.now(), data }, 200);
      return data;
    }
    throw err;
  }
  const data = repairMonthlyScaleBreaks(rawMonths);
  if (data.months.length > 0) {
    cacheSet(yahooMonthlyCache, cacheKey, { at: Date.now(), data }, 200);
    const nowYm = taipeiNowParts().today.slice(0, 7);
    const lastYm = rawMonths[rawMonths.length - 1]?.ym ?? "";
    const completeThroughLastMonth = lastYm !== "" && nextYm(lastYm) >= nowYm;
    await dlPut(
      key,
      "yahoo_monthly",
      rawMonths,
      "Yahoo Finance 月線",
      lastYm || null,
      completeThroughLastMonth
        ? 7 * 24 * 60 * 60 * 1000
        : YAHOO_MONTHLY_CACHE_MS,
    );
  }
  return data;
}

async function fetchIndexMonthlyCloses(ctx: Ctx): Promise<MonthClose[]> {
  const days = await fetchIndexOhlcWindow(
    ctx,
    "1999-01-01",
    taipeiNowParts().today,
  );
  // Days ascend, so the last write per year-month is the month-end close.
  const twse = new Map<string, number>();
  for (const d of days) twse.set(d.date.slice(0, 7), d.close);
  // The TWSE monthly tables fail intermittently (HiNetCDN 502s inside
  // the loader's parallel bursts), which can leave whole years
  // missing from the cache; Yahoo's ^TWII monthly bars — verified to
  // match the official month-end closes mid-series (2020-02: 11,292.17,
  // 2020-03: 9,708.06) — fill the gaps. TWSE values win wherever the
  // cache has them, which in practice covers the recent years,
  // including the latest month (Yahoo's newest complete monthly bar
  // can lag its final session).
  const yahoo = await fetchYahooMonthlyByTicker("^TWII", "^TWII").catch(
    () => ({ months: [] as MonthClose[], repairNotes: [] as string[] }),
  );
  const nowYm = taipeiNowParts().today.slice(0, 7);
  const merged = new Map<string, number>();
  for (const m of yahoo.months) {
    if (m.ym >= "1999-01" && m.ym < nowYm) merged.set(m.ym, m.close);
  }
  for (const [ym, close] of twse) {
    if (ym >= "1999-01" && ym < nowYm) merged.set(ym, close);
  }
  return [...merged.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([ym, close]) => ({ ym, close }));
}

function nextYm(ym: string): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return m === 12
    ? `${y + 1}-01`
    : `${y}-${String(m + 1).padStart(2, "0")}`;
}

const seasonalityMonthStatOut = z.object({
  month: z.number(),
  samples: z.number(),
  avgPct: z.number().nullable(),
  medianPct: z.number().nullable(),
  winRatePct: z.number().nullable(),
  bestPct: z.number().nullable(),
  worstPct: z.number().nullable(),
  compoundPct: z.number().nullable(),
});

const seasonalityComboOut = z.object({
  months: z.array(z.number()),
  blocks: z.number(),
  tradesPerYear: z.number(),
  totalPct: z.number(),
  annualPct: z.number(),
  yearsBeatPct: z.number(),
  positiveYearsPct: z.number(),
  worstYearPct: z.number(),
});

export const seasonalityResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  symbol: z.string(),
  name: z.string(),
  isIndex: z.boolean(),
  sourceNote: z.string(),
  dataFrom: z.string().nullable(),
  dataTo: z.string().nullable(),
  completeYears: z.array(z.number()),
  monthStats: z.array(seasonalityMonthStatOut),
  yearRows: z.array(
    z.object({
      year: z.number(),
      months: z.array(z.number().nullable()),
      yearPct: z.number().nullable(),
    }),
  ),
  buyHold: z
    .object({ totalPct: z.number(), annualPct: z.number() })
    .nullable(),
  combos: z.array(seasonalityComboOut),
});
export type SeasonalityOut = z.infer<typeof seasonalityResponse>;

export async function computeSeasonality(
  ctx: Ctx,
  symbol: string,
  yearsBack: number,
): Promise<SeasonalityOut> {
  const isIndex = symbol === "t00";
  const name = isIndex
    ? "加權指數"
    : (NAME_BY_SYMBOL.get(symbol) ?? symbol);
  const fail = (message: string): SeasonalityOut => ({
    ok: false,
    message,
    symbol,
    name,
    isIndex,
    sourceNote: "",
    dataFrom: null,
    dataTo: null,
    completeYears: [],
    monthStats: [],
    yearRows: [],
    buyHold: null,
    combos: [],
  });
  if (!isIndex && !NAME_BY_SYMBOL.has(symbol)) {
    return fail(`標的「${symbol}」不在 ${WATCHLIST_STOCKS.length} 檔觀察名單內。`);
  }
  const fetched = isIndex
    ? {
        months: await fetchIndexMonthlyCloses(ctx),
        repairNotes: [] as string[],
      }
    : await fetchYahooMonthlyCloses(symbol);
  const months = fetched.months;
  if (months.length < 13) {
    return fail(
      `「${name}」的月線資料不足（僅 ${months.length} 個月），無法計算季節性。`,
    );
  }
  // Monthly returns, only across consecutive months.
  type MonthReturn = { year: number; month: number; ret: number };
  const rets: MonthReturn[] = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    if (!prev || !cur || nextYm(prev.ym) !== cur.ym || prev.close <= 0) {
      continue;
    }
    rets.push({
      year: Number(cur.ym.slice(0, 4)),
      month: Number(cur.ym.slice(5, 7)),
      ret: cur.close / prev.close - 1,
    });
  }
  // Complete years = all 12 monthly returns present.
  const byYear = new Map<number, Map<number, number>>();
  for (const r of rets) {
    let y = byYear.get(r.year);
    if (!y) {
      y = new Map();
      byYear.set(r.year, y);
    }
    y.set(r.month, r.ret);
  }
  const allComplete = [...byYear.entries()]
    .filter(([, m]) => m.size === 12)
    .map(([y]) => y)
    .sort((a, b) => a - b);
  const completeYears =
    yearsBack > 0 ? allComplete.slice(-yearsBack) : allComplete;
  if (completeYears.length === 0) {
    return fail(
      `「${name}」沒有完整的 12 個月年度資料（上市時間太短），無法計算季節性。`,
    );
  }
  const yearSet = new Set(completeYears);
  const winRets = rets.filter((r) => yearSet.has(r.year));

  const pct = (frac: number): number => Math.round(frac * 10000) / 100;
  const monthStats: SeasonalityOut["monthStats"] = [];
  for (let m = 1; m <= 12; m++) {
    const vals = winRets
      .filter((r) => r.month === m)
      .map((r) => r.ret)
      .sort((a, b) => a - b);
    if (vals.length === 0) {
      monthStats.push({
        month: m,
        samples: 0,
        avgPct: null,
        medianPct: null,
        winRatePct: null,
        bestPct: null,
        worstPct: null,
        compoundPct: null,
      });
      continue;
    }
    const mid = Math.floor(vals.length / 2);
    const median =
      vals.length % 2 === 1
        ? (vals[mid] ?? 0)
        : ((vals[mid - 1] ?? 0) + (vals[mid] ?? 0)) / 2;
    monthStats.push({
      month: m,
      samples: vals.length,
      avgPct: pct(vals.reduce((s, v) => s + v, 0) / vals.length),
      medianPct: pct(median),
      winRatePct: pct(vals.filter((v) => v > 0).length / vals.length),
      bestPct: pct(vals[vals.length - 1] ?? 0),
      worstPct: pct(vals[0] ?? 0),
      compoundPct: pct(vals.reduce((s, v) => s * (1 + v), 1) - 1),
    });
  }

  const yearRows: SeasonalityOut["yearRows"] = completeYears.map((y) => {
    const ym = byYear.get(y);
    const cells: Array<number | null> = [];
    let yearFrac: number | null = null;
    if (ym) {
      let acc = 1;
      for (let m = 1; m <= 12; m++) {
        const r = ym.get(m);
        cells.push(r == null ? null : pct(r));
        if (r != null) acc *= 1 + r;
      }
      yearFrac = acc - 1;
    } else {
      for (let m = 1; m <= 12; m++) cells.push(null);
    }
    return {
      year: y,
      months: cells,
      yearPct: yearFrac == null ? null : pct(yearFrac),
    };
  });

  const bhYearFrac = new Map<number, number>();
  let bhTotal = 1;
  for (const y of completeYears) {
    const ym = byYear.get(y);
    if (!ym) continue;
    let acc = 1;
    for (let m = 1; m <= 12; m++) acc *= 1 + (ym.get(m) ?? 0);
    bhYearFrac.set(y, acc - 1);
    bhTotal *= acc;
  }
  const nYears = completeYears.length;
  const buyHold = {
    totalPct: pct(bhTotal - 1),
    annualPct: pct(Math.pow(bhTotal, 1 / nYears) - 1),
  };

  // Exhaustive subset search: for each round-trip count (circular
  // blocks of consecutive months), the subset with the highest
  // compounded return over the window's complete years.
  const combos: SeasonalityOut["combos"] = [];
  if (nYears >= 3) {
    const bestByBlocks = new Map<
      number,
      { mask: number; total: number; yearFracs: number[] }
    >();
    for (let mask = 1; mask < 4096; mask++) {
      let pop = 0;
      let blocks = 0;
      for (let m = 0; m < 12; m++) {
        if (mask & (1 << m)) {
          pop++;
          const prevBit = mask & (1 << ((m + 11) % 12));
          if (!prevBit) blocks++;
        }
      }
      if (pop === 12 || pop > 8 || blocks < 1 || blocks > 3) continue;
      let total = 1;
      const yearFracs: number[] = [];
      for (const y of completeYears) {
        const ym = byYear.get(y);
        if (!ym) continue;
        let acc = 1;
        for (let m = 1; m <= 12; m++) {
          if (mask & (1 << (m - 1))) acc *= 1 + (ym.get(m) ?? 0);
        }
        yearFracs.push(acc - 1);
        total *= acc;
      }
      const cur = bestByBlocks.get(blocks);
      if (!cur || total > cur.total) {
        bestByBlocks.set(blocks, { mask, total, yearFracs });
      }
    }
    for (const blocks of [1, 2, 3]) {
      const best = bestByBlocks.get(blocks);
      if (!best) continue;
      const comboMonths: number[] = [];
      for (let m = 1; m <= 12; m++) {
        if (best.mask & (1 << (m - 1))) comboMonths.push(m);
      }
      const beat = best.yearFracs.filter(
        (f, i) => f > (bhYearFrac.get(completeYears[i] ?? 0) ?? 0),
      ).length;
      combos.push({
        months: comboMonths,
        blocks,
        tradesPerYear: blocks * 2,
        totalPct: pct(best.total - 1),
        annualPct: pct(Math.pow(best.total, 1 / nYears) - 1),
        yearsBeatPct: pct(beat / Math.max(1, best.yearFracs.length)),
        positiveYearsPct: pct(
          best.yearFracs.filter((f) => f > 0).length /
            Math.max(1, best.yearFracs.length),
        ),
        worstYearPct: pct(Math.min(...best.yearFracs)),
      });
    }
  }

  return {
    ok: true,
    message:
      nYears >= 3
        ? ""
        : `完整年度僅 ${nYears} 年（少於 3 年），只列每月統計，不做最佳組合搜尋。`,
    symbol,
    name,
    isIndex,
    sourceNote:
      (isIndex
        ? "加權指數月末收盤：證交所發行量加權股價指數歷史資料（MI_5MINS_HIST）快取為主，缺月以 Yahoo Finance ^TWII 月線補齊；價格指數不含配息"
        : "個股月末收盤：Yahoo Finance 月線還原收盤（adjclose，含配息與分割調整；證交所無還原股價與長歷史月線公開來源，依資料來源政策此項保留 Yahoo）") +
      (fetched.repairNotes.length > 0
        ? `；${fetched.repairNotes.join("；")}`
        : ""),
    dataFrom: months[0]?.ym ?? null,
    dataTo: months[months.length - 1]?.ym ?? null,
    completeYears,
    monthStats,
    yearRows,
    buyHold,
    combos,
  };
}
