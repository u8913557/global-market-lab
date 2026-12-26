import {
  type Ctx,
  z,
} from "./runtime";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  WATCHLIST_STOCKS,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  fetchJson,
  fetchMisItemsBatched,
  parseNum,
  parseTwsePrice,
  round2,
  taipeiEpochSec,
  taipeiNowParts,
  upsertChunked,
} from "./shared-market-runtime";
import {
  storeCtx,
} from "./action-context";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
} from "drizzle-orm";
import {
  isoAddDays,
  prevWeekdayIso,
} from "./shared-etf-history";
import {
  TW_SUFFIX_CACHE,
  twSuffixOrder,
  tzDateIso,
} from "./shared-international";
import {
  tzHm,
} from "./shared-focus-market";
import {
  fetchEtfBasics,
  type InstDay,
} from "./shared-market-boards";
import { fetchT86Day, fetchTpex3InstiDay } from "./market-institutional-data";
import {
  fetchCompanyProfiles,
  fetchMisEtfNav,
} from "./shared-fundamentals";

// ---------------------------------------------------------------------------
// 開盤法盤中清單 (added 2026-12-22, user request P0+P1 after the
// 開盤法 screenshot: 描述層 + 5分K判定，參考截圖元素、不照抄適合分數）.
//
// Scope: the Taiwan watchlist only (WATCHLIST_STOCKS, 33 names).
// P0 描述層 per row: 法人買賣超（張）under the name with its date
// (三大法人合計 = 外資＋投信＋自營商； T86 / TPEx 3insti are
// published after the close, so intraday this is the PREVIOUS
// session — labelled, never dressed as intraday flow), 週轉率
// (session volume ÷ shares/units outstanding), 均量比
// （同時段均量比： Yahoo 5-minute cumulative volume through the
// last completed bar ÷ the same-clock cumulative average of the
// prior 4 sessions — both legs Yahoo so the volume口徑 matches;
// Yahoo Taiwan volume undercounts the official figure, which is
// exactly why the numerator is NOT the MIS official volume),
// intraday sparkline, today's day-candle icon (OHLC so far) and
// 漲停/跌停 markers (MIS u/w limit prices, computed fallback).
// P1 判定： entry prices are the FIRST 5-minute bar's high/low
// (09:00–09:05). Only COMPLETED 5K closes judge; the forming bar
// and the live price are shown as provisional position only.
//   突破 breakout: a completed close strictly above first-bar high
//   假突破 false_breakout: after 突破， a completed close back
//     strictly below the entry high (first such close)
//   破頂翻 top_flip: after 突破， 2 consecutive completed closes
//     strictly below the entry high; a later close back above it
//     is 破頂翻後站回 (top_flip_recovered)
//   破底翻 bottom_flip: after a completed close strictly below
//     the first-bar low, 2 consecutive completed closes strictly
//     above that low; one such close is 站回低點待確認
//     (reclaiming), the initial break is 跌破第一根低點
//     (broke_low), and a close back below the low after 破底翻
//     is 破底翻後跌回 (bottom_flip_failed)
//   區間內 inside: no completed close has left the first-bar range
// Equality with an entry price is neither a break nor a reclaim
// (strictly through only). No 適合分數 / 摩卡三件事 (P2, needs
// replay validation first per the user's standing rule).
//
// Sources (TWSE-first policy): live price / day OHLC / volume /
// limit prices from TWSE MIS getStockInfo (one request, whole
// watchlist); 5K bars from the TWSE MIS chart endpoint
// (getChartOhlcStatis per symbol, today only) when it returns
// OHLC rows for today, else Yahoo Finance 5-minute bars
// (range=1mo, delayed — Taiwan bars lag badly at the open,
// verified 2026-12-22 09:13 still on the previous session, so
// the bar date/time and delay are labelled per row and a stale
// Yahoo day never judges today's session). Shares outstanding:
// t187ap03 company tables (ordinary) / MIS all_etf units with
// t187ap47_L fallback (ETF). Institutional: T86 (listed) /
// TPEx 3insti (OTC), latest published day. Every failure states
// its cause in warnings / row notes; nothing is estimated.
// Read-only; payload cached 45 s with in-flight dedupe.
// ---------------------------------------------------------------------------

const openingStateEnum = z.enum([
  "breakout",
  "false_breakout",
  "top_flip",
  "top_flip_recovered",
  "bottom_flip",
  "bottom_flip_failed",
  "broke_low",
  "reclaiming",
  "inside",
  "insufficient",
]);
type OpeningState = z.infer<typeof openingStateEnum>;

const OPENING_STATE_LABEL: Record<OpeningState, string> = {
  breakout: "突破",
  false_breakout: "假突破",
  top_flip: "破頂翻",
  top_flip_recovered: "破頂翻後站回",
  bottom_flip: "破底翻",
  bottom_flip_failed: "破底翻後跌回",
  broke_low: "跌破第一根低點",
  reclaiming: "站回低點待確認",
  inside: "區間內",
  insufficient: "資料不足",
};

const openingRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  market: z.enum(["listed", "otc"]),
  isEtf: z.boolean(),
  price: z.number().nullable(),
  prevClose: z.number().nullable(),
  changePct: z.number().nullable(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  volumeLots: z.number().nullable(),
  limitUp: z.number().nullable(),
  limitDown: z.number().nullable(),
  atLimitUp: z.boolean(),
  atLimitDown: z.boolean(),
  turnoverPct: z.number().nullable(),
  sharesOutstanding: z.number().nullable(),
  turnoverNote: z.string().nullable(),
  instDate: z.string().nullable(),
  instTotalLots: z.number().nullable(),
  instForeignLots: z.number().nullable(),
  instTrustLots: z.number().nullable(),
  instDealerLots: z.number().nullable(),
  instNote: z.string().nullable(),
  volRatio: z.number().nullable(),
  volRatioDays: z.number(),
  volRatioAsOf: z.string().nullable(),
  volRatioNote: z.string().nullable(),
  entryHigh: z.number().nullable(),
  entryLow: z.number().nullable(),
  state: openingStateEnum,
  stateLabel: z.string(),
  stateSince: z.string().nullable(),
  lastBarClose: z.number().nullable(),
  lastBarTime: z.string().nullable(),
  barsUsed: z.number(),
  events: z.array(
    z.object({
      time: z.string(),
      label: z.string(),
      close: z.number(),
      // Machine state + trigger bar start (minutes since Taipei
      // midnight) so the replay validation can consume the exact
      // same event stream the live list shows.
      state: openingStateEnum,
      startMin: z.number(),
    }),
  ),
  spark: z.array(z.object({ minutes: z.number(), price: z.number() })),
  barSource: z.string(),
  barDate: z.string().nullable(),
  quoteSource: z.string(),
  quoteTime: z.string().nullable(),
  note: z.string().nullable(),
});

export const openingListResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  sessionDate: z.string().nullable(),
  isToday: z.boolean(),
  marketOpen: z.boolean(),
  fetchedAt: z.string(),
  quoteSourceLabel: z.string(),
  instDateListed: z.string().nullable(),
  instDateOtc: z.string().nullable(),
  warnings: z.array(z.string()),
  rows: z.array(openingRowOut),
});

type OpeningRow = z.infer<typeof openingRowOut>;
export type OpeningListOut = z.infer<typeof openingListResponse>;

type OpeningBar = {
  // Bar start, minutes since Taipei midnight (540 = 09:00).
  startMin: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  completed: boolean;
};

function hmOfMinutes(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length) as R[];
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next;
        next += 1;
        const item = items[i] as T;
        out[i] = await fn(item);
      }
    },
  );
  await Promise.all(workers);
  return out;
}

// Taiwan tick sizes for the computed limit-price fallback (MIS
// u/w is authoritative when present; the fallback can be off on
// an ex-dividend day, which the row note states).
function twTickSize(price: number, isEtf: boolean): number {
  if (isEtf) return price < 50 ? 0.01 : 0.05;
  if (price < 10) return 0.01;
  if (price < 50) return 0.05;
  if (price < 100) return 0.1;
  if (price < 500) return 0.5;
  if (price < 1000) return 1;
  return 5;
}

function computedLimitPrices(
  prevClose: number,
  isEtf: boolean,
): { limitUp: number; limitDown: number } {
  const upRaw = prevClose * 1.1;
  const downRaw = prevClose * 0.9;
  const upTick = twTickSize(upRaw, isEtf);
  const downTick = twTickSize(downRaw, isEtf);
  return {
    limitUp: round2(Math.floor(upRaw / upTick + 1e-9) * upTick),
    limitDown: round2(Math.ceil(downRaw / downTick - 1e-9) * downTick),
  };
}

/** The 5K state machine over completed bars (first bar included
 *  in `bars`; judging starts from the second bar's close). */
function judgeOpeningBars(bars: OpeningBar[]): {
  state: OpeningState;
  stateSince: string | null;
  entryHigh: number | null;
  entryLow: number | null;
  lastBarClose: number | null;
  lastBarTime: string | null;
  barsUsed: number;
  events: OpeningRow["events"];
  note: string | null;
} {
  const completed = bars.filter((b) => b.completed);
  const first = completed[0];
  if (!first || first.startMin !== 540) {
    return {
      state: "insufficient",
      stateSince: null,
      entryHigh: null,
      entryLow: null,
      lastBarClose: null,
      lastBarTime: null,
      barsUsed: completed.length,
      events: [],
      note:
        completed.length === 0
          ? "第一根 5 分 K（09:00–09:05）尚未完成，判定待第一根收盤"
          : "缺第一根 5 分 K（09:00–09:05），無法定進場價，不判定",
    };
  }
  const entryHigh = round2(first.high);
  const entryLow = round2(first.low);
  // Holder object: TS control-flow narrowing would otherwise
  // pin `state` to its "inside" initializer (assignments happen
  // inside the setState closure) and reject the comparisons.
  const stateBox: { state: OpeningState } = { state: "inside" };
  let stateSince: string | null = null;
  let everBreakout = false;
  let everBrokeLow = false;
  let consecBelowHigh = 0;
  let consecAboveLow = 0;
  const events: OpeningRow["events"] = [];
  const setState = (next: OpeningState, bar: OpeningBar) => {
    if (next === stateBox.state) return;
    stateBox.state = next;
    stateSince = hmOfMinutes(Math.min(bar.startMin + 5, 810));
    events.push({
      time: stateSince,
      label: OPENING_STATE_LABEL[next],
      close: round2(bar.close),
      state: next,
      startMin: bar.startMin,
    });
  };
  for (const bar of completed.slice(1)) {
    const c = bar.close;
    if (c > entryHigh) {
      consecBelowHigh = 0;
      consecAboveLow += 1;
      const next: OpeningState =
        stateBox.state === "top_flip" ? "top_flip_recovered" : "breakout";
      everBreakout = true;
      setState(next, bar);
    } else if (c < entryLow) {
      consecAboveLow = 0;
      consecBelowHigh += 1;
      everBrokeLow = true;
      if (everBreakout && consecBelowHigh >= 2) setState("top_flip", bar);
      else if (stateBox.state === "bottom_flip") setState("bottom_flip_failed", bar);
      else setState("broke_low", bar);
    } else if (
      c < entryHigh &&
      everBreakout &&
      (stateBox.state === "breakout" ||
        stateBox.state === "false_breakout" ||
        stateBox.state === "top_flip_recovered")
    ) {
      consecBelowHigh += 1;
      setState(consecBelowHigh >= 2 ? "top_flip" : "false_breakout", bar);
    } else if (
      c > entryLow &&
      everBrokeLow &&
      (stateBox.state === "broke_low" ||
        stateBox.state === "reclaiming" ||
        stateBox.state === "bottom_flip_failed")
    ) {
      consecAboveLow += 1;
      setState(consecAboveLow >= 2 ? "bottom_flip" : "reclaiming", bar);
    }
    // Inside the first-bar range (or exactly on an entry price)
    // with no live sequence: the state persists （破底翻/破頂翻
    // hold until their invalidation close; 區間內 stays).
  }
  const last = completed[completed.length - 1] as OpeningBar;
  return {
    state: stateBox.state,
    stateSince,
    entryHigh,
    entryLow,
    lastBarClose: round2(last.close),
    lastBarTime: hmOfMinutes(Math.min(last.startMin + 5, 810)),
    barsUsed: completed.length,
    events,
    note:
      completed.length === 1
        ? "第一根 5 分 K 已完成，待第二根收盤開始判定"
        : null,
  };
}

type MisOpeningQuote = {
  date: string;
  time: string | null;
  price: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  limitUp: number | null;
  limitDown: number | null;
  volumeLots: number | null;
};

/** MIS getStockInfo for the whole watchlist via the batched
 *  fetcher (small sequential batches with retry, same as the
 *  quote refresh), parsed for the opening list: z/pz/trade.z
 *  price fallback chain identical to doRefreshQuote, plus u/w
 *  limit prices and v cumulative lots. Throws only when no batch
 *  landed at all, so the caller can label the Yahoo fallback; a
 *  partial landing parses what arrived. */
async function fetchMisOpeningQuotes(): Promise<{
  bySymbol: Map<string, MisOpeningQuote>;
  sessionDate: string | null;
}> {
  const { items, failures } = await fetchMisItemsBatched([
    "t00",
    ...WATCHLIST_STOCKS.map((s) => s.symbol),
  ]);
  if (items.length === 0) {
    throw new Error(
      `證交所 MIS 未回傳報價列${failures.length > 0 ? `（${failures.join("；")}）` : ""}`,
    );
  }
  const bySymbol = new Map<string, MisOpeningQuote>();
  let indexDate: string | null = null;
  for (const item of items) {
    const symbol = item.c ?? "";
    const rawDate = item.d ?? "";
    const date =
      rawDate.length === 8
        ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
        : "";
    if (symbol === "t00" && date) indexDate = date;
    if (!NAME_BY_SYMBOL.has(symbol) || !date) continue;
    const headline = parseTwsePrice(item.z) ?? parseTwsePrice(item.pz);
    const tradePrice =
      headline == null ? parseTwsePrice(item.trade?.z) : null;
    bySymbol.set(symbol, {
      date,
      time:
        tradePrice != null
          ? (item.trade?.t ?? item.t ?? "").slice(0, 5) || null
          : (item.t ?? "").slice(0, 5) || null,
      price: headline ?? tradePrice,
      open: parseTwsePrice(item.o),
      high: parseTwsePrice(item.h),
      low: parseTwsePrice(item.l),
      prevClose: parseTwsePrice(item.y),
      limitUp: parseTwsePrice(item.u),
      limitDown: parseTwsePrice(item.w),
      volumeLots: parseNum(item.v),
    });
  }
  if (bySymbol.size === 0) throw new Error("證交所 MIS 報價列無觀察名單標的");
  const dates = [...bySymbol.values()].map((q) => q.date).sort();
  return {
    bySymbol,
    sessionDate: indexDate ?? dates[dates.length - 1] ?? null,
  };
}

// --- 開盤法 5-minute bars入庫 (2026-12-23) ------------------------------
// Yahoo 5m bars (live list + replay) and MIS today bars accumulate
// in opening_bars. Coverage metadata (checked-from date, latest
// session, metaPrevClose, suffix) lives in download_cache; a read
// inside the 45 s live cadence serves the DB, otherwise only the
// missing head segment or the new tail downloads. `completed` is
// recomputed at read time, never stored as truth.

type OpeningCoverage = {
  checkedFrom: string;
  to: string;
  metaPrevClose: number | null;
  suffix: string;
};

function openingBarCompleted(
  date: string,
  startMin: number,
  today: string,
  nowMinutes: number,
): boolean {
  return (
    date < today ||
    (date === today &&
      (startMin + 5 <= nowMinutes ||
        (startMin >= 810 && nowMinutes >= 810)))
  );
}

async function loadStoredOpeningDays(
  symbol: string,
  source: string,
  fromDate: string,
  today: string,
  nowMinutes: number,
): Promise<Array<{ date: string; bars: OpeningBar[] }>> {
  const ctx = storeCtx();
  if (!ctx) return [];
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.openingBars)
      .where(
        and(
          eq(schema.openingBars.symbol, symbol),
          eq(schema.openingBars.source, source),
          gte(schema.openingBars.date, fromDate),
        ),
      )
      .orderBy(asc(schema.openingBars.date), asc(schema.openingBars.startMin));
    const byDate = new Map<string, OpeningBar[]>();
    for (const r of rows) {
      const list = byDate.get(r.date) ?? [];
      list.push({
        startMin: r.startMin,
        open: r.open ?? r.close,
        high: r.high ?? r.close,
        low: r.low ?? r.close,
        close: r.close,
        volume: r.volume,
        completed: openingBarCompleted(r.date, r.startMin, today, nowMinutes),
      });
      byDate.set(r.date, list);
    }
    return [...byDate.entries()]
      .map(([date, bars]) => ({ date, bars }))
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

async function storeOpeningDays(
  symbol: string,
  source: string,
  days: Array<{ date: string; bars: OpeningBar[] }>,
): Promise<void> {
  const now = new Date();
  const rows: Array<Record<string, unknown>> = [];
  for (const day of days) {
    for (const bar of day.bars) {
      rows.push({
        symbol,
        source,
        date: day.date,
        startMin: bar.startMin,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        fetchedAt: now,
      });
    }
  }
  await upsertChunked(
    schema.openingBars,
    rows,
    [
      schema.openingBars.symbol,
      schema.openingBars.source,
      schema.openingBars.date,
      schema.openingBars.startMin,
    ],
    ["open", "high", "low", "close", "volume", "fetchedAt"],
  );
}

/** TWSE MIS chart bars for one symbol, today only. The t00 index
 *  leg of this endpoint returns 1-minute closes (verified
 *  2026-12-21); for a stock the row shape is verified at runtime
 *  here: rows must carry numeric o/h/l/c — a closes-only reply
 *  cannot set the first-bar high/low entry prices, so it is
 *  rejected with the actual field names stated and the caller
 *  falls back to Yahoo. 1-minute rows are aggregated into
 *  5-minute bars by end time; 5-minute rows are taken as-is. */
async function fetchMisOpeningBars(
  symbol: string,
  today: string,
  nowMinutes: number,
): Promise<{ bars: OpeningBar[]; date: string } | { error: string }> {
  // Stored today bars serve inside the 45 s live cadence, and for
  // good once the session is final (2026-12-23 入庫）.
  const marker = await dlGet(`opening-mis:${symbol}:${today}`);
  const storedDays = await loadStoredOpeningDays(
    symbol,
    "mis_5m",
    today,
    today,
    nowMinutes,
  );
  const storedToday = storedDays.find((d) => d.date === today);
  if (storedToday && storedToday.bars.length > 0) {
    const lastStart =
      storedToday.bars[storedToday.bars.length - 1]?.startMin ?? 0;
    const final = nowMinutes >= 13 * 60 + 35 && lastStart >= 805;
    if (final || dlIsFresh(marker)) {
      return { bars: storedToday.bars, date: today };
    }
  }
  const ex = OTC_SYMBOLS.has(symbol) ? "otc" : "tse";
  let data: {
    rtmessage?: string;
    lastDatetime?: string;
    staticObj?: { key?: string };
    ohlcArray?: Array<Record<string, string>>;
  };
  try {
    data =
      ((await fetchJson(
        `https://mis.twse.com.tw/stock/api/getChartOhlcStatis.jsp?ch=${symbol}.tw&ex=${ex}&_=${Date.now()}`,
        10000,
        { Referer: `https://mis.twse.com.tw/stock/fibest.jsp?stock=${symbol}` },
      )) as typeof data | null) ?? {};
  } catch (err) {
    if (storedToday && storedToday.bars.length > 0) {
      return { bars: storedToday.bars, date: today };
    }
    return {
      error: `證交所 MIS 分時抓取失敗（${err instanceof Error ? err.message : String(err)}）`,
    };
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
    return {
      error: `證交所 MIS 分時未回傳（${data.rtmessage ?? "無資料"}；非交易時段 MIS 不提供分時）`,
    };
  }
  if (date !== today) {
    return {
      error: `證交所 MIS 分時日期為 ${date ?? "不明"}，非今日，不用於今日判定`,
    };
  }
  type MinuteRow = {
    endMin: number;
    open: number;
    high: number;
    low: number;
    close: number;
  };
  const parsed: MinuteRow[] = [];
  let withOhlc = 0;
  for (const row of rows) {
    const ts = /^(\d{2})(\d{2})\d{2}$/.exec(row.ts ?? "");
    if (!ts) continue;
    const endMin = Number(ts[1]) * 60 + Number(ts[2]);
    const o = parseTwsePrice(row.o);
    const h = parseTwsePrice(row.h);
    const l = parseTwsePrice(row.l);
    const c = parseTwsePrice(row.c);
    if (o != null && h != null && l != null && c != null) {
      withOhlc += 1;
      parsed.push({
        endMin,
        open: round2(o),
        high: round2(h),
        low: round2(l),
        close: round2(c),
      });
    } else if (c != null) {
      const rc = round2(c);
      parsed.push({ endMin, open: rc, high: rc, low: rc, close: rc });
    }
  }
  if (parsed.length === 0 || withOhlc < parsed.length * 0.8) {
    const fields = Object.keys(rows[0] ?? {}).join(",");
    return {
      error: `證交所 MIS 分時列缺完整高低點（欄位 ${fields}），無法定第一根 5K 進場價`,
    };
  }
  parsed.sort((a, b) => a.endMin - b.endMin);
  const spacings: number[] = [];
  for (let i = 1; i < parsed.length; i += 1) {
    const a = parsed[i - 1] as MinuteRow;
    const b = parsed[i] as MinuteRow;
    if (b.endMin > a.endMin) spacings.push(b.endMin - a.endMin);
  }
  spacings.sort((a, b) => a - b);
  const medianSpacing = spacings[Math.floor(spacings.length / 2)] ?? 1;
  const bars: OpeningBar[] = [];
  if (medianSpacing >= 5) {
    for (const r of parsed) {
      const startMin = r.endMin - 5;
      if (startMin < 540 || startMin >= 810) continue;
      bars.push({
        startMin,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        volume: null,
        completed: r.endMin <= nowMinutes,
      });
    }
  } else {
    const buckets = new Map<number, OpeningBar>();
    for (const r of parsed) {
      if (r.endMin <= 540 || r.endMin > 810) continue;
      const endMin = 540 + Math.ceil((r.endMin - 540) / 5) * 5;
      const startMin = endMin - 5;
      const existing = buckets.get(startMin);
      if (!existing) {
        buckets.set(startMin, {
          startMin,
          open: r.open,
          high: r.high,
          low: r.low,
          close: r.close,
          volume: null,
          completed: endMin <= nowMinutes,
        });
      } else {
        existing.high = Math.max(existing.high, r.high);
        existing.low = Math.min(existing.low, r.low);
        existing.close = r.close;
      }
    }
    bars.push(...[...buckets.values()].sort((a, b) => a.startMin - b.startMin));
  }
  if (bars.length === 0) {
    return { error: "證交所 MIS 分時無 09:00 後的 K 棒" };
  }
  await storeOpeningDays(symbol, "mis_5m", [{ date, bars }]);
  await dlPut(
    `opening-mis:${symbol}:${today}`,
    "opening_bars",
    { bars: bars.length },
    "證交所 MIS 分時",
    date,
    45 * 1000,
  );
  return { bars, date };
}

type YahooOpeningDays = {
  // Sessions ascending; each day's bars ascending by startMin.
  days: Array<{ date: string; bars: OpeningBar[] }>;
  // meta.previousClose: official close of the session before
  // the latest session in the payload (bar-derived prevClose
  // can be off when the prior day's closing print is missing).
  metaPrevClose: number | null;
  error: string | null;
};

/** Yahoo Finance 5-minute bars, ~1 month (prior sessions feed
 *  the 同時段均量比 denominator; the latest session is the 5K
 *  fallback). Timestamps are bar starts (09:00 bar = 09:00–09:05,
 *  verified against 1-minute aggregation 2026-12-22); the 13:30
 *  closing-auction print is kept for the sparkline but excluded
 *  from judging (startMin >= 810 never completes as a 5K). */
async function fetchYahooOpeningBars(
  symbol: string,
  today: string,
  nowMinutes: number,
  // Live list: last 8 sessions （均量比 needs 5). Replay validation:
  // the widest 5-minute window Yahoo serves (~60 sessions; range=3mo
  // is rejected with "must be within the last 60 days") — keep all.
  // Bars accumulate in opening_bars (2026-12-23 入庫）: only the
  // missing head segment or the new tail downloads; a read inside
  // the 45 s live cadence, or one whose latest session is final,
  // serves the DB.
  opts: { range?: "1mo" | "60d"; keepDays?: number } = {},
): Promise<YahooOpeningDays> {
  const wantFrom = isoAddDays(today, opts.range === "60d" ? -62 : -32);
  const coverageKey = `opening-coverage:${symbol}`;
  const coverageRow = await dlGet(coverageKey);
  const coverage = dlParse<OpeningCoverage>(coverageRow);
  const storedDays = await loadStoredOpeningDays(
    symbol,
    "yahoo_5m",
    wantFrom,
    today,
    nowMinutes,
  );
  const needHead = !coverage || coverage.checkedFrom > wantFrom;
  const latestStored = storedDays[storedDays.length - 1];
  const latestFinal =
    latestStored != null &&
    (latestStored.date < today
      ? !(taipeiNowParts().dow >= 1 && taipeiNowParts().dow <= 5 && nowMinutes >= 9 * 60)
      : nowMinutes >= 13 * 60 + 35 &&
        (latestStored.bars[latestStored.bars.length - 1]?.startMin ?? 0) >=
          805);
  if (!needHead && storedDays.length > 0 && (dlIsFresh(coverageRow) || latestFinal)) {
    return {
      days: storedDays.slice(-(opts.keepDays ?? 8)),
      metaPrevClose: coverage?.metaPrevClose ?? null,
      error: null,
    };
  }
  let lastError = "Yahoo Finance 5 分鐘線未回應";
  const suffixOrder: Array<".TW" | ".TWO"> =
    coverage?.suffix === ".TW" || coverage?.suffix === ".TWO"
      ? [
          coverage.suffix,
          ...twSuffixOrder(symbol).filter((x) => x !== coverage.suffix),
        ]
      : twSuffixOrder(symbol);
  for (const suffix of suffixOrder) {
    try {
      // Download only what is missing: the head segment when the
      // requested window reaches before checked coverage, else the
      // tail after the last stored bar (1-bar overlap). The very
      // first fetch uses the range form, as before.
      let query: string;
      if (!coverage || storedDays.length === 0) {
        query = `range=${opts.range ?? "1mo"}`;
      } else if (needHead) {
        // Widening the window (live 1mo -> replay 60d): fetch the
        // head segment; when the tail is also behind, one wider
        // period covers both instead of leaving the latest session
        // missing. Coverage then records the wider checked-from, so
        // later reads are tail-only again.
        query = latestFinal
          ? `period1=${taipeiEpochSec(wantFrom, 0)}&period2=${taipeiEpochSec(coverage.checkedFrom, 0) + 86400}`
          : `period1=${taipeiEpochSec(wantFrom, 0)}&period2=${Math.floor(Date.now() / 1000) + 3600}`;
      } else if (latestStored) {
        const lastStart =
          latestStored.bars[latestStored.bars.length - 1]?.startMin ?? 540;
        query = `period1=${taipeiEpochSec(latestStored.date, lastStart)}&period2=${Math.floor(Date.now() / 1000) + 3600}`;
      } else {
        query = `range=${opts.range ?? "1mo"}`;
      }
      const payload = (await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}${suffix}?interval=5m&${query}`,
        15000,
      )) as {
        chart?: {
          result?: Array<{
            meta?: { previousClose?: number | null };
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };
      const result = payload.chart?.result?.[0];
      const stamps = result?.timestamp ?? [];
      const quote = result?.indicators?.quote?.[0];
      const byDate = new Map<string, Map<number, OpeningBar>>();
      for (let i = 0; i < stamps.length; i += 1) {
        const ts = stamps[i];
        const o = quote?.open?.[i];
        const h = quote?.high?.[i];
        const l = quote?.low?.[i];
        const c = quote?.close?.[i];
        if (
          ts == null ||
          o == null ||
          h == null ||
          l == null ||
          c == null ||
          !(o > 0) ||
          !(h > 0) ||
          !(l > 0) ||
          !(c > 0)
        ) {
          continue;
        }
        const date = tzDateIso(ts, "Asia/Taipei");
        const time = tzHm(ts, "Asia/Taipei");
        const [hh = 0, mm = 0] = time.split(":").map(Number);
        const startMin = hh * 60 + mm;
        // Yahoo appends a stray regularMarketTime point bar
        // intraday (e.g. 09:03:26, o=h=l=c, v=0 — verified
        // 2026-12-22); only on-grid 5-minute starts are bars.
        if (startMin < 540 || startMin > 810 || startMin % 5 !== 0) continue;
        const vol = quote?.volume?.[i];
        const dayMap = byDate.get(date) ?? new Map<number, OpeningBar>();
        dayMap.set(startMin, {
          startMin,
          open: round2(o),
          high: round2(h),
          low: round2(l),
          close: round2(c),
          volume:
            vol != null && Number.isFinite(vol) && vol >= 0 ? vol : null,
          completed: openingBarCompleted(date, startMin, today, nowMinutes),
        });
        byDate.set(date, dayMap);
      }
      const fetchedDays = [...byDate.entries()]
        .map(([date, map]) => ({
          date,
          bars: [...map.values()].sort((a, b) => a.startMin - b.startMin),
        }))
        .filter((d) => d.bars.length > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
      if (fetchedDays.length === 0 && storedDays.length === 0) {
        lastError = "Yahoo Finance 5 分鐘線無資料";
        continue;
      }
      TW_SUFFIX_CACHE.set(symbol, suffix);
      await storeOpeningDays(symbol, "yahoo_5m", fetchedDays);
      const metaPrev = result?.meta?.previousClose;
      const metaPrevClose =
        metaPrev != null && Number.isFinite(metaPrev) && metaPrev > 0
          ? round2(metaPrev)
          : (coverage?.metaPrevClose ?? null);
      const mergedDays = await loadStoredOpeningDays(
        symbol,
        "yahoo_5m",
        wantFrom,
        today,
        nowMinutes,
      );
      const days = mergedDays.length > 0 ? mergedDays : fetchedDays;
      await dlPut(
        coverageKey,
        "opening_bars",
        {
          checkedFrom:
            coverage && coverage.checkedFrom < wantFrom
              ? coverage.checkedFrom
              : wantFrom,
          to: days[days.length - 1]?.date ?? today,
          metaPrevClose,
          suffix,
        } satisfies OpeningCoverage,
        "Yahoo Finance 5 分鐘線",
        days[days.length - 1]?.date ?? null,
        45 * 1000,
      );
      return {
        days: days.slice(-(opts.keepDays ?? 8)),
        metaPrevClose,
        error: null,
      };
    } catch (err) {
      lastError = `Yahoo Finance 5 分鐘線抓取失敗（${err instanceof Error ? err.message : String(err)}）`;
    }
  }
  if (storedDays.length > 0) {
    return {
      days: storedDays.slice(-(opts.keepDays ?? 8)),
      metaPrevClose: coverage?.metaPrevClose ?? null,
      error: null,
    };
  }
  return { days: [], metaPrevClose: null, error: lastError };
}

/** 同時段均量比 from Yahoo days: cumulative volume through the
 *  session's last completed bar ÷ the mean cumulative volume
 *  through the same clock bar over up to 4 prior sessions. */
function openingVolRatio(
  yahoo: YahooOpeningDays,
  sessionDate: string,
): {
  ratio: number | null;
  daysUsed: number;
  asOf: string | null;
  note: string | null;
} {
  const session = yahoo.days.find((d) => d.date === sessionDate);
  if (!session) {
    const latest = yahoo.days[yahoo.days.length - 1];
    return {
      ratio: null,
      daysUsed: 0,
      asOf: null,
      note: latest
        ? `Yahoo 量能最新只到 ${latest.date}，${sessionDate} 同時段均量比待更新`
        : (yahoo.error ?? "Yahoo 量能未取得"),
    };
  }
  const completed = session.bars.filter((b) => b.completed);
  const lastCompleted = completed[completed.length - 1];
  if (!lastCompleted) {
    return {
      ratio: null,
      daysUsed: 0,
      asOf: null,
      note: "第一根 5 分 K 尚未完成，均量比待第一根收盤",
    };
  }
  const asOfStart = lastCompleted.startMin;
  const cumThrough = (bars: OpeningBar[]): number =>
    bars
      .filter((b) => b.startMin <= asOfStart && b.startMin < 810)
      .reduce((sum, b) => sum + (b.volume ?? 0), 0);
  const todayCum = cumThrough(session.bars);
  const priors = yahoo.days
    .filter((d) => d.date < sessionDate)
    .slice(-4)
    .map((d) => cumThrough(d.bars))
    .filter((v) => v > 0);
  if (priors.length < 2) {
    return {
      ratio: null,
      daysUsed: priors.length,
      asOf: hmOfMinutes(Math.min(asOfStart + 5, 810)),
      note: `前幾日同時段量樣本不足（${priors.length} 日，需 ≥2 日）`,
    };
  }
  const avg = priors.reduce((a, b) => a + b, 0) / priors.length;
  if (!(avg > 0) || !(todayCum > 0)) {
    return {
      ratio: null,
      daysUsed: priors.length,
      asOf: hmOfMinutes(Math.min(asOfStart + 5, 810)),
      note: "Yahoo 同時段累計量為零，均量比不計算",
    };
  }
  return {
    ratio: Math.round((todayCum / avg) * 100) / 100,
    daysUsed: priors.length,
    asOf: hmOfMinutes(Math.min(asOfStart + 5, 810)),
    note: null,
  };
}

const openingInstCache = new Map<
  string,
  { at: number; day: InstDay | null }
>();

/** Latest published institutional day at or before fromIso
 *  (walking back over weekdays; T86/TPEx publish after the
 *  close, so intraday this lands on the previous session).
 *  Cached 20 minutes per market+from-date. */
async function latestOpeningInstDay(
  market: "listed" | "otc",
  fromIso: string,
): Promise<InstDay | null> {
  const key = `${market}@${fromIso}`;
  const cached = openingInstCache.get(key);
  // A day older than the latest expected publication (today
  // after 15:00, else the previous weekday) is likely a flaky
  // fetch that walked too far back (TPEx timeouts observed
  // 2026-12-22) — cache it only briefly so it self-heals.
  const nowParts = taipeiNowParts();
  const expected =
    nowParts.minutes >= 15 * 60 && nowParts.dow >= 1 && nowParts.dow <= 5
      ? fromIso
      : prevWeekdayIso(fromIso);
  const ttl =
    cached?.day && cached.day.date >= expected
      ? 20 * 60 * 1000
      : 3 * 60 * 1000;
  if (cached && Date.now() - cached.at < ttl) return cached.day;
  const fetcher = market === "listed" ? fetchT86Day : fetchTpex3InstiDay;
  let day: InstDay | null = null;
  const cursor = new Date(`${fromIso}T00:00:00Z`);
  let firstCandidate = true;
  for (let scanned = 0; scanned < 14 && !day; scanned += 1) {
    const dow = cursor.getUTCDay();
    const iso = cursor.toISOString().slice(0, 10);
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    if (dow === 0 || dow === 6) continue;
    // One retry on the freshest candidate: a transient timeout
    // there must not silently demote the list to an older day.
    const attempts = firstCandidate ? 2 : 1;
    firstCandidate = false;
    for (let attempt = 0; attempt < attempts && !day; attempt += 1) {
      try {
        day = await fetcher(iso);
      } catch {
        day = null;
      }
    }
  }
  openingInstCache.set(key, { at: Date.now(), day });
  return day;
}

let openingListCache: { at: number; value: OpeningListOut } | null = null;
let openingListInFlight: Promise<OpeningListOut> | null = null;

export async function loadOpeningList(force = false): Promise<OpeningListOut> {
  if (
    !force &&
    openingListCache &&
    Date.now() - openingListCache.at < 45 * 1000
  ) {
    return openingListCache.value;
  }
  if (openingListInFlight) return openingListInFlight;
  openingListInFlight = loadOpeningListUncached()
    .then((value) => {
      openingListCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      openingListInFlight = null;
    });
  return openingListInFlight;
}

async function loadOpeningListUncached(): Promise<OpeningListOut> {
  const now = taipeiNowParts();
  const today = now.today;
  const warnings: string[] = [];

  const [misResult, yahooBySymbol, instListed, instOtc, profiles, etfNav, etfBasics] =
    await Promise.all([
      fetchMisOpeningQuotes().then(
        (v) => ({ ok: true as const, ...v }),
        (err: unknown) => ({
          ok: false as const,
          bySymbol: new Map<string, MisOpeningQuote>(),
          sessionDate: null,
          error: err instanceof Error ? err.message : String(err),
        }),
      ),
      mapLimit(WATCHLIST_STOCKS, 8, async (s) => ({
        symbol: s.symbol,
        yahoo: await fetchYahooOpeningBars(s.symbol, today, now.minutes),
      })).then((list) => new Map(list.map((x) => [x.symbol, x.yahoo]))),
      latestOpeningInstDay("listed", today),
      latestOpeningInstDay("otc", today),
      fetchCompanyProfiles().catch(() => new Map()),
      fetchMisEtfNav().catch(() => new Map()),
      fetchEtfBasics().catch(() => null),
    ]);

  const yahooLatestDate =
    [...yahooBySymbol.values()]
      .map((y) => y.days[y.days.length - 1]?.date ?? "")
      .filter(Boolean)
      .sort()
      .pop() ?? null;
  const sessionDate =
    [misResult.sessionDate, yahooLatestDate]
      .filter((d): d is string => Boolean(d))
      .sort()
      .pop() ?? null;
  const isToday = sessionDate === today;
  const weekday = now.dow >= 1 && now.dow <= 5;
  const marketOpen =
    isToday && weekday && now.minutes >= 540 && now.minutes < 810;

  if (!misResult.ok) {
    warnings.push(
      `證交所 MIS 即時報價抓取失敗（${"error" in misResult ? misResult.error : "未知錯誤"}），現價與漲跌停改用 Yahoo Finance 5 分鐘線（延遲行情，逐列標最新一根時間）。`,
    );
  } else if (misResult.sessionDate && sessionDate && misResult.sessionDate < sessionDate) {
    warnings.push(
      `證交所 MIS 報價日期為 ${misResult.sessionDate}，落後清單交易日 ${sessionDate}，現價改用 Yahoo Finance 5 分鐘線（延遲）。`,
    );
  }
  const yahooFailed = [...yahooBySymbol.entries()]
    .filter(([, y]) => y.days.length === 0)
    .map(([symbol]) => symbol);
  if (yahooFailed.length > 0) {
    warnings.push(
      `Yahoo Finance 5 分鐘線未取得：${yahooFailed.join("、")}（該列均量比與備援判定缺資料，不以其他量冒充）。`,
    );
  }
  if (sessionDate && !isToday) {
    warnings.push(
      `目前非盤中或今日資料尚未更新，清單為 ${sessionDate} 交易日（法人為其最新公布日，逐列標日期）。`,
    );
  }
  if (!instListed) {
    warnings.push("上市法人買賣超（證交所 T86）暫時無法取得，上市列法人欄留空。");
  }
  if (!instOtc) {
    warnings.push("上櫃法人買賣超（櫃買中心三大法人）暫時無法取得，上櫃列法人欄留空。");
  }

  // MIS chart bars only make sense for today's session and only
  // when the MIS host answered the quote request at all.
  const misBarsBySymbol = new Map<
    string,
    { bars: OpeningBar[]; date: string } | { error: string }
  >();
  if (misResult.ok && isToday && sessionDate) {
    const results = await mapLimit(WATCHLIST_STOCKS, 8, async (s) => ({
      symbol: s.symbol,
      result: await fetchMisOpeningBars(s.symbol, today, now.minutes),
    }));
    for (const r of results) misBarsBySymbol.set(r.symbol, r.result);
    const fellBack = results.filter((r) => "error" in r.result);
    if (fellBack.length > 0) {
      const firstError = fellBack[0]?.result;
      warnings.push(
        `證交所 MIS 分時 ${fellBack.length}/${WATCHLIST_STOCKS.length} 檔未取得或不可用（例：${firstError && "error" in firstError ? firstError.error : "未知"}），該列 5 分 K 判定改用 Yahoo Finance 5 分鐘線（延遲，逐列標來源與最新一根時間）。`,
      );
    }
  }

  const rows: OpeningRow[] = WATCHLIST_STOCKS.map((stock) => {
    const symbol = stock.symbol;
    const market: "listed" | "otc" = OTC_SYMBOLS.has(symbol)
      ? "otc"
      : "listed";
    const isEtf = symbol.startsWith("00");
    const yahoo = yahooBySymbol.get(symbol) ?? { days: [], metaPrevClose: null, error: "未取得" };
    const yahooSession = sessionDate
      ? yahoo.days.find((d) => d.date === sessionDate)
      : undefined;
    const yahooPrevDay = sessionDate
      ? [...yahoo.days].filter((d) => d.date < sessionDate).pop()
      : undefined;
    const mis =
      misResult.ok && sessionDate && misResult.bySymbol.get(symbol)?.date === sessionDate
        ? misResult.bySymbol.get(symbol)
        : undefined;

    // Quote leg: MIS first, Yahoo session aggregate fallback.
    let price: number | null = null;
    let prevClose: number | null = null;
    let open: number | null = null;
    let high: number | null = null;
    let low: number | null = null;
    let volumeLots: number | null = null;
    let limitUp: number | null = null;
    let limitDown: number | null = null;
    let quoteSource = "未取得";
    let quoteTime: string | null = null;
    let limitNote: string | null = null;
    if (mis && mis.price != null) {
      price = mis.price;
      prevClose = mis.prevClose;
      open = mis.open;
      high = mis.high;
      low = mis.low;
      volumeLots = mis.volumeLots;
      limitUp = mis.limitUp;
      limitDown = mis.limitDown;
      quoteSource = "證交所 MIS 即時報價";
      quoteTime = mis.time;
    } else if (yahooSession && yahooSession.bars.length > 0) {
      const bars = yahooSession.bars;
      const last = bars[bars.length - 1] as OpeningBar;
      price = round2(last.close);
      open = round2((bars[0] as OpeningBar).open);
      high = round2(Math.max(...bars.map((b) => b.high)));
      low = round2(Math.min(...bars.map((b) => b.low)));
      prevClose =
        yahoo.metaPrevClose != null &&
        yahoo.days[yahoo.days.length - 1]?.date === sessionDate
          ? yahoo.metaPrevClose
          : yahooPrevDay
            ? round2(
                (yahooPrevDay.bars[yahooPrevDay.bars.length - 1] as OpeningBar)
                  .close,
              )
            : null;
      const volShares = bars.reduce((sum, b) => sum + (b.volume ?? 0), 0);
      volumeLots = volShares > 0 ? Math.round(volShares / 1000) : null;
      quoteSource = "Yahoo Finance 5 分鐘線（延遲）";
      quoteTime = hmOfMinutes(Math.min(last.startMin + 5, 810));
    }
    if ((limitUp == null || limitDown == null) && prevClose != null) {
      const computed = computedLimitPrices(prevClose, isEtf);
      limitUp = limitUp ?? computed.limitUp;
      limitDown = limitDown ?? computed.limitDown;
      limitNote = "漲跌停價以昨收 ±10% 依升降單位推算（除權息日可能與官方參考價不同）";
    }
    const changePct =
      price != null && prevClose != null && prevClose > 0
        ? round2(((price - prevClose) / prevClose) * 100)
        : null;
    const atLimitUp =
      price != null && limitUp != null && price >= limitUp - 0.001;
    const atLimitDown =
      price != null && limitDown != null && price <= limitDown + 0.001;

    // Turnover: session volume ÷ shares/units outstanding.
    let sharesOutstanding: number | null = null;
    let sharesSource = "";
    if (isEtf) {
      const navUnits = etfNav.get(symbol)?.units ?? null;
      const basicUnits = etfBasics?.map.get(symbol) ?? null;
      if (navUnits != null && navUnits > 0) {
        sharesOutstanding = navUnits;
        sharesSource = "證交所 MIS ETF 淨值揭露發行單位數";
      } else if (basicUnits != null && basicUnits > 0) {
        sharesOutstanding = basicUnits;
        sharesSource = "證交所 t187ap47_L 發行單位數";
      }
    } else {
      const profile = profiles.get(`${market}:${symbol}`);
      if (profile?.shares != null && profile.shares > 0) {
        sharesOutstanding = profile.shares;
        sharesSource =
          market === "otc"
            ? "櫃買中心公司基本資料已發行股數"
            : "證交所 t187ap03_L 已發行普通股數";
      }
    }
    const turnoverPct =
      volumeLots != null && sharesOutstanding != null
        ? Math.round(((volumeLots * 1000) / sharesOutstanding) * 100 * 10000) /
          10000
        : null;
    const turnoverNote =
      turnoverPct != null
        ? `成交量（${quoteSource}）÷ ${sharesSource}`
        : volumeLots == null
          ? "成交量未取得，週轉率不計算"
          : "發行股數/單位數未取得，週轉率不計算";

    // Institutional: latest published day, three-party total.
    const instDay = market === "listed" ? instListed : instOtc;
    const inst = instDay?.nets.get(symbol);
    const lots = (shares: number) => Math.round(shares / 1000);
    const instFields = inst
      ? {
          instDate: instDay?.date ?? null,
          instTotalLots: lots(inst.foreign + inst.trust + inst.dealer),
          instForeignLots: lots(inst.foreign),
          instTrustLots: lots(inst.trust),
          instDealerLots: lots(inst.dealer),
          instNote: null as string | null,
        }
      : {
          instDate: instDay?.date ?? null,
          instTotalLots: null,
          instForeignLots: null,
          instTrustLots: null,
          instDealerLots: null,
          instNote: instDay
            ? `${market === "listed" ? "證交所 T86" : "櫃買中心三大法人日報"} ${instDay.date} 未含此檔，法人欄留空`
            : "法人日報暫時無法取得",
        };

    // 5K bars: MIS chart (today) first, Yahoo session fallback.
    const misBars = misBarsBySymbol.get(symbol);
    let bars: OpeningBar[] = [];
    let barSource = "未取得";
    let barDate: string | null = null;
    let barNote: string | null = null;
    if (misBars && "bars" in misBars) {
      bars = misBars.bars;
      barDate = misBars.date;
      barSource = "證交所 MIS 分時";
    } else if (yahooSession) {
      bars = yahooSession.bars;
      barDate = yahooSession.date;
      barSource = "Yahoo Finance 5 分鐘線（延遲）";
      if (misBars && "error" in misBars) barNote = misBars.error;
    } else {
      const latest = yahoo.days[yahoo.days.length - 1];
      barDate = latest?.date ?? null;
      barSource = latest
        ? "Yahoo Finance 5 分鐘線（延遲）"
        : "未取得";
      barNote = latest
        ? `Yahoo 5 分鐘線最新只到 ${latest.date}，${sessionDate ?? "今日"} 判定待更新（延遲行情，不以舊日 K 棒判定）`
        : (yahoo.error ?? "5 分鐘線未取得");
      if (misBars && "error" in misBars) {
        barNote = `${misBars.error}；${barNote}`;
      }
    }
    const judged = judgeOpeningBars(bars);
    const spark = bars
      .filter((b) => b.startMin < 810)
      .map((b) => ({
        minutes: Math.min(b.startMin + 5, 810),
        price: round2(b.close),
      }));
    const vol = sessionDate
      ? openingVolRatio(yahoo, sessionDate)
      : { ratio: null, daysUsed: 0, asOf: null, note: "交易日未定" };

    const notes = [judged.note, barNote, limitNote].filter(
      (n): n is string => Boolean(n),
    );
    return {
      symbol,
      name: stock.name,
      market,
      isEtf,
      price: price != null ? round2(price) : null,
      prevClose: prevClose != null ? round2(prevClose) : null,
      changePct,
      open: open != null ? round2(open) : null,
      high: high != null ? round2(high) : null,
      low: low != null ? round2(low) : null,
      volumeLots,
      limitUp,
      limitDown,
      atLimitUp,
      atLimitDown,
      turnoverPct,
      sharesOutstanding,
      turnoverNote,
      ...instFields,
      volRatio: vol.ratio,
      volRatioDays: vol.daysUsed,
      volRatioAsOf: vol.asOf,
      volRatioNote: vol.note,
      entryHigh: judged.entryHigh,
      entryLow: judged.entryLow,
      state: judged.state,
      stateLabel: OPENING_STATE_LABEL[judged.state],
      stateSince: judged.stateSince,
      lastBarClose: judged.lastBarClose,
      lastBarTime: judged.lastBarTime,
      barsUsed: judged.barsUsed,
      events: judged.events,
      spark,
      barSource,
      barDate,
      quoteSource,
      quoteTime,
      note: notes.length > 0 ? notes.join("；") : null,
    };
  });

  const priced = rows.filter((r) => r.price != null).length;
  return {
    ok: priced > 0,
    message:
      priced > 0
        ? `開盤法清單已載入（${sessionDate ?? "日期不明"}，${priced}/${rows.length} 檔有報價）`
        : "開盤法清單暫時無法取得報價（證交所 MIS 與 Yahoo Finance 皆未回應），稍後自動再試",
    sessionDate,
    isToday,
    marketOpen,
    fetchedAt: new Date().toISOString(),
    quoteSourceLabel: misResult.ok
      ? "證交所 MIS 即時報價（5 分 K：證交所 MIS 分時優先，Yahoo Finance 延遲備援）"
      : "Yahoo Finance 5 分鐘線（延遲；證交所 MIS 本次未回應）",
    instDateListed: instListed?.date ?? null,
    instDateOtc: instOtc?.date ?? null,
    warnings,
    rows,
  };
}

// ---------------------------------------------------------------------------
// 開盤法判定回放驗證 (added 2026-12-22, user request 「做回放驗證後
// 完整這功能」): historical replay of the four headline 5K判定
// （突破/假突破/破頂翻/破底翻） over the obtainable intraday
// history, deciding which判定 may be presented as 訊號 and which
// stay 描述層.
//
// Data: TWSE-first policy, but TWSE MIS chart is today-only —
// there is no official historical intraday source, so the replay
// history is Yahoo Finance 5-minute bars, range=60d, the widest
// window Yahoo serves for 5m (verified 2026-12-22: 2330 returns
// 60 sessions 2026-09-24..12-22; range=3mo is rejected, "must be
// within the last 60 days"). Universe = today's 33-name watchlist
// applied retroactively (survivorship noted on the page). Only
// completed sessions (strictly before Taipei today) with the
// first bar present and >= 50 bars enter; excluded stock-days are
// counted and stated. Prices are Yahoo's unadjusted prints, so
// 次日報酬 across an ex-dividend date includes the ex-div drop.
//
// Method: the SAME judgeOpeningBars state machine as the live
// list runs over each stock-day; the sample unit is the FIRST
// entry into each判定 per stock-day (later re-entries the same
// day are not double-counted). Reference price = the trigger
// bar's close (the close that confirmed the判定）. Horizons:
// 當日 = trigger close -> same-day close; 次日 = trigger close
// -> next session's close (cumulative, includes the rest of
// today). Direction: 突破/破底翻 are 偏多 (win = return > 0),
// 假突破/破頂翻 are 偏空/警示 (win = return < 0); ties (return
// exactly 0, common at tick granularity) are not wins. Baseline
// （基準）: the same stock-day pool entered unconditionally at
// the SAME clock bar as each trigger — for every event, all
// eligible stock-days' return from that bar's close — so trigger
// timing (early vs late) cannot manufacture an edge. No fees,
// tax or slippage are deducted; stated on the page.
//
// Gate (pre-declared, shown on the page before the numbers; same
// spirit as the W/M 型態 gate): a判定 is upgraded to 訊號 only
// when 當日 and 次日 samples are both >= 100 AND on BOTH horizons
// its directional win rate beats the baseline win rate AND its
// directional median return is positive and beats the baseline
// directional median. Anything else stays 描述層 with the
// failing items named. Overlapping samples (same day across
// names, consecutive days) are not independent — the page says
// so; the gate is a presentation rule, not a significance test.
//
// Persistence: one opening_replay_runs row per fresh computation
// with >= 30/33 symbols fetched; getOpeningReplay returns the
// latest stored run, recomputing when none exists, when the
// stored run predates Taipei today (the 60-session window rolls
// daily), or on force. A failed/insufficient recompute keeps the
// last stored conclusion and says so in warnings.
// ---------------------------------------------------------------------------

const openingReplayHorizonOut = z.object({
  n: z.number(),
  // Directional win rate % (ties are not wins).
  winRatePct: z.number().nullable(),
  baselineWinRatePct: z.number().nullable(),
  // Directional median/mean return % (sign-flipped for 偏空判定，
  // so positive always means "moved the判定's way").
  medianDirPct: z.number().nullable(),
  baselineMedianDirPct: z.number().nullable(),
  meanDirPct: z.number().nullable(),
  // Raw (unsigned) median return % for reference.
  medianRawPct: z.number().nullable(),
});

const openingReplayStateOut = z.object({
  state: openingStateEnum,
  label: z.string(),
  direction: z.enum(["long", "short"]),
  directionLabel: z.string(),
  // First-entry samples per stock-day.
  samples: z.number(),
  // Median trigger clock time (bar end, HH:MM).
  medianTriggerTime: z.string().nullable(),
  sameDay: openingReplayHorizonOut,
  nextDay: openingReplayHorizonOut,
  gatePassed: z.boolean(),
  // Gate items that failed, in plain language (empty when passed).
  gateFailures: z.array(z.string()),
});

export const openingReplayResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  // ISO instant of the computation behind these numbers.
  executedAt: z.string().nullable(),
  // True when these are the stored numbers from an earlier run
  // (not recomputed by this call).
  fromStore: z.boolean(),
  dateFrom: z.string().nullable(),
  dateTo: z.string().nullable(),
  sessions: z.number(),
  stockDays: z.number(),
  excludedStockDays: z.number(),
  stocksOk: z.number(),
  stocksTotal: z.number(),
  missingSymbols: z.array(z.string()),
  // Pre-declared gate parameters, echoed so the page states the
  // exact rule the verdicts used.
  gateMinSamples: z.number(),
  states: z.array(openingReplayStateOut),
  passedStates: z.array(openingStateEnum),
  warnings: z.array(z.string()),
});
export type OpeningReplayOut = z.infer<typeof openingReplayResponse>;
type OpeningReplayHorizon = z.infer<typeof openingReplayHorizonOut>;

const OPENING_REPLAY_GATE_MIN_SAMPLES = 100;
const OPENING_REPLAY_TARGETS: Array<{
  state: OpeningState;
  direction: "long" | "short";
}> = [
  { state: "breakout", direction: "long" },
  { state: "bottom_flip", direction: "long" },
  { state: "false_breakout", direction: "short" },
  { state: "top_flip", direction: "short" },
];

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] as number;
  return sorted.length % 2 === 1
    ? hi
    : ((sorted[mid - 1] as number) + hi) / 2;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

type OpeningReplayStockDay = {
  symbol: string;
  date: string;
  bars: OpeningBar[];
  dayClose: number;
  nextClose: number | null;
};

async function computeOpeningReplay(): Promise<OpeningReplayOut> {
  const now = taipeiNowParts();
  const fetched = await mapLimit(WATCHLIST_STOCKS, 8, async (s) => ({
    symbol: s.symbol,
    yahoo: await fetchYahooOpeningBars(s.symbol, now.today, now.minutes, {
      range: "60d",
      keepDays: 90,
    }),
  }));
  const missingSymbols: string[] = [];
  const stockDays: OpeningReplayStockDay[] = [];
  let excludedStockDays = 0;
  for (const { symbol, yahoo } of fetched) {
    // Completed sessions only: today never enters (its判定 are
    // still forming), even after the close — the window rolls
    // tomorrow and today's session joins then, whole.
    const days = yahoo.days.filter((d) => d.date < now.today);
    if (days.length === 0) {
      missingSymbols.push(symbol);
      continue;
    }
    const closes = days.map((d) => {
      const last = d.bars[d.bars.length - 1] as OpeningBar;
      return last.close;
    });
    days.forEach((day, idx) => {
      const bars = day.bars.filter((b) => b.startMin < 810);
      const first = bars[0];
      const lastJudging = bars[bars.length - 1];
      if (
        !first ||
        first.startMin !== 540 ||
        bars.length < 50 ||
        !lastJudging ||
        lastJudging.startMin < 800
      ) {
        excludedStockDays += 1;
        return;
      }
      stockDays.push({
        symbol,
        date: day.date,
        // Judging bars only; dayClose keeps the 13:30 closing
        // print when Yahoo provides it.
        bars: bars.map((b) => ({ ...b, completed: true })),
        dayClose: closes[idx] as number,
        nextClose: idx + 1 < closes.length ? (closes[idx + 1] as number) : null,
      });
    });
  }
  const stocksOk = WATCHLIST_STOCKS.length - missingSymbols.length;
  const dates = [...new Set(stockDays.map((d) => d.date))].sort();
  const base: OpeningReplayOut = {
    ok: false,
    message: "",
    executedAt: new Date().toISOString(),
    fromStore: false,
    dateFrom: dates[0] ?? null,
    dateTo: dates[dates.length - 1] ?? null,
    sessions: dates.length,
    stockDays: stockDays.length,
    excludedStockDays,
    stocksOk,
    stocksTotal: WATCHLIST_STOCKS.length,
    missingSymbols,
    gateMinSamples: OPENING_REPLAY_GATE_MIN_SAMPLES,
    states: [],
    passedStates: [],
    warnings: [],
  };
  if (stocksOk < 30 || stockDays.length < 500) {
    return {
      ...base,
      message: `回放資料不足（Yahoo Finance 5 分鐘線取得 ${stocksOk}/${WATCHLIST_STOCKS.length} 檔、可用股票日 ${stockDays.length}），不下結論、不覆蓋先前驗證。`,
    };
  }

  // Baseline pools by trigger clock bar: every eligible
  // stock-day's forward return from that bar's close.
  const poolSame = new Map<number, number[]>();
  const poolNext = new Map<number, number[]>();
  for (const sd of stockDays) {
    for (const bar of sd.bars) {
      const same = poolSame.get(bar.startMin) ?? [];
      same.push(sd.dayClose / bar.close - 1);
      poolSame.set(bar.startMin, same);
      if (sd.nextClose != null) {
        const next = poolNext.get(bar.startMin) ?? [];
        next.push(sd.nextClose / bar.close - 1);
        poolNext.set(bar.startMin, next);
      }
    }
  }

  // First entry into each target判定 per stock-day, judged by
  // the live state machine itself.
  type ReplayEvent = {
    state: OpeningState;
    startMin: number;
    sameRet: number;
    nextRet: number | null;
  };
  const events: ReplayEvent[] = [];
  for (const sd of stockDays) {
    const judged = judgeOpeningBars(sd.bars);
    const seen = new Set<OpeningState>();
    for (const ev of judged.events) {
      if (seen.has(ev.state)) continue;
      seen.add(ev.state);
      if (!OPENING_REPLAY_TARGETS.some((t) => t.state === ev.state)) continue;
      events.push({
        state: ev.state,
        startMin: ev.startMin,
        sameRet: sd.dayClose / ev.close - 1,
        nextRet: sd.nextClose != null ? sd.nextClose / ev.close - 1 : null,
      });
    }
  }

  const horizonStats = (
    evs: ReplayEvent[],
    sign: 1 | -1,
    pick: (e: ReplayEvent) => number | null,
    pool: Map<number, number[]>,
  ): OpeningReplayHorizon => {
    const usable = evs.filter((e) => pick(e) != null);
    const rets = usable.map((e) => pick(e) as number);
    const dir = rets.map((r) => sign * r);
    const baseline: number[] = [];
    for (const e of usable) {
      for (const r of pool.get(e.startMin) ?? []) baseline.push(sign * r);
    }
    const pct = (v: number | null) => (v == null ? null : round3(v * 100));
    return {
      n: rets.length,
      winRatePct:
        rets.length > 0
          ? round3((dir.filter((r) => r > 0).length / dir.length) * 100)
          : null,
      baselineWinRatePct:
        baseline.length > 0
          ? round3((baseline.filter((r) => r > 0).length / baseline.length) * 100)
          : null,
      medianDirPct: pct(medianOf(dir)),
      baselineMedianDirPct: pct(medianOf(baseline)),
      meanDirPct:
        dir.length > 0
          ? pct(dir.reduce((a, b) => a + b, 0) / dir.length)
          : null,
      medianRawPct: pct(medianOf(rets)),
    };
  };

  const states = OPENING_REPLAY_TARGETS.map((target) => {
    const sign: 1 | -1 = target.direction === "long" ? 1 : -1;
    const evs = events.filter((e) => e.state === target.state);
    const sameDay = horizonStats(evs, sign, (e) => e.sameRet, poolSame);
    const nextDay = horizonStats(evs, sign, (e) => e.nextRet, poolNext);
    const failures: string[] = [];
    const checkHorizon = (label: string, h: OpeningReplayHorizon) => {
      if (h.n < OPENING_REPLAY_GATE_MIN_SAMPLES) {
        failures.push(
          `${label}樣本 ${h.n} < ${OPENING_REPLAY_GATE_MIN_SAMPLES}`,
        );
      }
      if (
        h.winRatePct == null ||
        h.baselineWinRatePct == null ||
        h.winRatePct <= h.baselineWinRatePct
      ) {
        failures.push(
          `${label}勝率 ${h.winRatePct ?? "—"}% 未優於基準 ${h.baselineWinRatePct ?? "—"}%`,
        );
      }
      if (h.medianDirPct == null || h.medianDirPct <= 0) {
        failures.push(
          `${label}方向中位報酬 ${h.medianDirPct ?? "—"}% 未為正`,
        );
      } else if (
        h.baselineMedianDirPct == null ||
        h.medianDirPct <= h.baselineMedianDirPct
      ) {
        failures.push(
          `${label}方向中位報酬 ${h.medianDirPct}% 未優於基準 ${h.baselineMedianDirPct ?? "—"}%`,
        );
      }
    };
    checkHorizon("當日", sameDay);
    checkHorizon("次日", nextDay);
    const triggerMedian = medianOf(evs.map((e) => e.startMin));
    return {
      state: target.state,
      label: OPENING_STATE_LABEL[target.state],
      direction: target.direction,
      directionLabel: target.direction === "long" ? "偏多" : "偏空警示",
      samples: evs.length,
      medianTriggerTime:
        triggerMedian == null
          ? null
          : hmOfMinutes(Math.round(triggerMedian) + 5),
      sameDay,
      nextDay,
      gatePassed: failures.length === 0,
      gateFailures: failures,
    };
  });

  const passedStates = states.filter((s) => s.gatePassed).map((s) => s.state);
  return {
    ...base,
    ok: true,
    message:
      passedStates.length > 0
        ? `回放完成：${passedStates.map((s) => OPENING_STATE_LABEL[s]).join("、")} 過門檻，升級為訊號呈現；其餘維持描述層。`
        : "回放完成：四種判定皆未過門檻，全部維持描述層。",
    states,
    passedStates,
    warnings:
      missingSymbols.length > 0
        ? [
            `Yahoo Finance 本次未取得 ${missingSymbols.join("、")} 的 5 分鐘線，該 ${missingSymbols.length} 檔未進回放樣本。`,
          ]
        : [],
  };
}

let openingReplayInFlight: Promise<OpeningReplayOut> | null = null;

export async function loadOpeningReplay(
  ctx: Ctx,
  force: boolean,
): Promise<OpeningReplayOut> {
  const db = ctx.db<typeof schema>();
  const storedRows = await db
    .select()
    .from(schema.openingReplayRuns)
    .orderBy(
      desc(schema.openingReplayRuns.executedAt),
      desc(schema.openingReplayRuns.id),
    )
    .limit(1);
  const storedRow = storedRows[0];
  let stored: OpeningReplayOut | null = null;
  if (storedRow) {
    try {
      const parsed = openingReplayResponse.safeParse(
        JSON.parse(storedRow.resultJson) as unknown,
      );
      if (parsed.success && parsed.data.ok) {
        stored = { ...parsed.data, fromStore: true };
      }
    } catch {
      stored = null;
    }
  }
  const today = taipeiNowParts().today;
  const storedIsToday =
    stored?.executedAt != null &&
    tzDateIso(Math.floor(Date.parse(stored.executedAt) / 1000), "Asia/Taipei") ===
      today;
  if (stored && storedIsToday && !force) return stored;

  if (!openingReplayInFlight) {
    openingReplayInFlight = computeOpeningReplay().finally(() => {
      openingReplayInFlight = null;
    });
  }
  let fresh: OpeningReplayOut;
  try {
    fresh = await openingReplayInFlight;
  } catch (err) {
    if (stored) {
      return {
        ...stored,
        warnings: [
          ...stored.warnings,
          `本次重新驗證失敗（${err instanceof Error ? err.message : String(err)}），顯示上次存檔結論。`,
        ],
      };
    }
    return {
      ok: false,
      message: `回放驗證失敗（${err instanceof Error ? err.message : String(err)}），稍後再試。`,
      executedAt: null,
      fromStore: false,
      dateFrom: null,
      dateTo: null,
      sessions: 0,
      stockDays: 0,
      excludedStockDays: 0,
      stocksOk: 0,
      stocksTotal: WATCHLIST_STOCKS.length,
      missingSymbols: [],
      gateMinSamples: OPENING_REPLAY_GATE_MIN_SAMPLES,
      states: [],
      passedStates: [],
      warnings: [],
    };
  }
  if (!fresh.ok) {
    // Insufficient data never overwrites the last conclusion.
    if (stored) {
      return { ...stored, warnings: [...stored.warnings, fresh.message] };
    }
    return fresh;
  }
  await db.insert(schema.openingReplayRuns).values({
    asOf: fresh.dateTo,
    dateFrom: fresh.dateFrom,
    dateTo: fresh.dateTo,
    sessions: fresh.sessions,
    stockDays: fresh.stockDays,
    stocksOk: fresh.stocksOk,
    stocksTotal: fresh.stocksTotal,
    passedStates: fresh.passedStates.join(","),
    resultJson: JSON.stringify(fresh),
    executedAt: new Date(fresh.executedAt ?? Date.now()),
  });
  return fresh;
}
