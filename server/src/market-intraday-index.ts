import { type ChannelIntradayOut } from "./shared-simulation-engine";
import {
  dlGet,
  dlIsFresh,
  dlPut,
  fetchJson,
  loadIntradaySession,
  round2,
  storeIntradaySession,
  taipeiEpochSec,
  taipeiNowParts,
  type IntradayPointRow,
} from "./shared-market-runtime";
import { isoAddDays } from "./shared-etf-history";
import { storeCtx } from "./action-context";
import * as schema from "./schema";
import { and, asc, eq, gte } from "drizzle-orm";
import { tzDateIso } from "./shared-international";
import { INTRADAY_CACHE_MS, tzHm } from "./shared-focus-market";

/** Stored Yahoo ^TWII 1-minute bars (2026-12-23 入庫）, shared by
 *  the channel chart and the war-room script: sessions accumulate
 *  in intraday_points under symbol ^TWII / source yahoo_1m; a read
 *  inside the 60 s check window serves the DB, otherwise only the
 *  tail after the last stored minute downloads (full 5-day range
 *  only when nothing is stored yet). Throws only when nothing is
 *  stored and the download fails. */
export async function ensureTwiiIntraday(): Promise<{
  bars: ChannelIntradayOut["bars"];
  prevClose: number | null;
  fetchedAt: number;
}> {
  const today = taipeiNowParts().today;
  const fromDate = isoAddDays(today, -9);
  const loadStored = async (): Promise<{
    bars: ChannelIntradayOut["bars"];
    prevClose: number | null;
    fetchedAt: number;
    lastDate: string | null;
    lastMinute: number;
  }> => {
    const ctx = storeCtx();
    const empty = {
      bars: [] as ChannelIntradayOut["bars"],
      prevClose: null,
      fetchedAt: 0,
      lastDate: null,
      lastMinute: 0,
    };
    if (!ctx) return empty;
    try {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.intradayPoints)
        .where(
          and(
            eq(schema.intradayPoints.symbol, "^TWII"),
            eq(schema.intradayPoints.source, "yahoo_1m"),
            gte(schema.intradayPoints.date, fromDate),
          ),
        )
        .orderBy(
          asc(schema.intradayPoints.date),
          asc(schema.intradayPoints.minute),
        );
      const bars = rows
        .filter((r) => r.close != null)
        .map((r) => ({
          date: r.date,
          minutes: r.minute,
          open: r.open ?? r.close ?? 0,
          high: r.high ?? r.close ?? 0,
          low: r.low ?? r.close ?? 0,
          close: r.close ?? 0,
        }));
      const last = bars[bars.length - 1];
      let prevClose: number | null = null;
      let fetchedAt = 0;
      if (last) {
        const session = await loadIntradaySession(
          "^TWII",
          "yahoo_1m",
          last.date,
        );
        prevClose = session?.prevClose ?? null;
        fetchedAt = session?.fetchedAt ?? 0;
      }
      return {
        bars,
        prevClose,
        fetchedAt,
        lastDate: last?.date ?? null,
        lastMinute: last?.minutes ?? 0,
      };
    } catch {
      return empty;
    }
  };
  const stored = await loadStored();
  const marker = await dlGet("twii-1m:checked");
  if (stored.bars.length > 0 && dlIsFresh(marker)) {
    return stored;
  }
  try {
    const query =
      stored.lastDate != null
        ? `period1=${taipeiEpochSec(stored.lastDate, Math.max(0, stored.lastMinute - 1))}&period2=${Math.floor(Date.now() / 1000) + 3600}`
        : "range=5d";
    const payload = (await fetchJson(
      `https://query1.finance.yahoo.com/v8/finance/chart/%5ETWII?interval=1m&${query}`,
      15000,
    )) as {
      chart?: {
        result?: Array<{
          meta?: {
            previousClose?: number | null;
            chartPreviousClose?: number | null;
          };
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = payload.chart?.result?.[0];
    const stamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    const byDate = new Map<string, IntradayPointRow[]>();
    for (let i = 0; i < stamps.length; i++) {
      const ts = stamps[i];
      const open = quote?.open?.[i];
      const high = quote?.high?.[i];
      const low = quote?.low?.[i];
      const close = quote?.close?.[i];
      if (
        ts == null ||
        open == null ||
        high == null ||
        low == null ||
        close == null ||
        ![open, high, low, close].every(
          (v) => Number.isFinite(v) && v > 0,
        )
      ) {
        continue;
      }
      const date = tzDateIso(ts, "Asia/Taipei");
      const [h = 0, m = 0] = tzHm(ts, "Asia/Taipei").split(":").map(Number);
      const minutes = h * 60 + m;
      if (minutes < 540 || minutes > 810) continue;
      const list = byDate.get(date) ?? [];
      list.push({
        minute: minutes,
        price: round2(close),
        volume: null,
        value: null,
        open: round2(open),
        high: round2(high),
        low: round2(low),
        close: round2(close),
      });
      byDate.set(date, list);
    }
    if (byDate.size === 0 && stored.bars.length === 0) {
      throw new Error("Yahoo ^TWII 1 分鐘線無資料");
    }
    const prevRaw =
      result?.meta?.previousClose ?? result?.meta?.chartPreviousClose;
    const prevClose =
      prevRaw != null && Number.isFinite(prevRaw) && prevRaw > 0
        ? round2(prevRaw)
        : null;
    const nowParts = taipeiNowParts();
    const dates = [...byDate.keys()].sort();
    for (const date of dates) {
      const points = byDate.get(date) ?? [];
      const lastMinute = points[points.length - 1]?.minute ?? 0;
      const final =
        date < today ||
        (date === today &&
          nowParts.minutes >= 13 * 60 + 35 &&
          lastMinute >= 810);
      await storeIntradaySession(
        "^TWII",
        "yahoo_1m",
        date,
        date === dates[dates.length - 1] ? prevClose : null,
        final,
        points,
      );
    }
    await dlPut(
      "twii-1m:checked",
      "intraday_points",
      { sessions: dates.length },
      "Yahoo Finance ^TWII 1 分鐘線",
      dates[dates.length - 1] ?? null,
      INTRADAY_CACHE_MS,
    );
  } catch (err) {
    if (stored.bars.length === 0) throw err;
  }
  const merged = await loadStored();
  return merged.bars.length > 0 ? merged : stored;
}

/** Yahoo ^TWII 1-minute OHLC, last ~5 trading days — the same
 *  1-minute channel fetchWarIntraday reads for the war-room script,
 *  widened to range=5d and keeping OHLC so the client can aggregate
 *  1/5/15/30/60 分 candles. No new source; failure states the cause. */
export async function loadChannelIntraday(): Promise<ChannelIntradayOut> {
  const fetchedAt = new Date().toISOString();
  try {
    // Stored ^TWII 1-minute bars; only the new tail downloads.
    const { bars } = await ensureTwiiIntraday();
    if (bars.length === 0) throw new Error("Yahoo ^TWII 1 分鐘線無資料");
    const last = bars[bars.length - 1];
    const lastTime = last
      ? `${String(Math.floor(last.minutes / 60)).padStart(2, "0")}:${String(last.minutes % 60).padStart(2, "0")}`
      : null;
    return {
      ok: true,
      message: `Yahoo Finance ^TWII 1 分鐘線（延遲）${bars[0]?.date ?? ""} 至 ${last?.date ?? ""} ${lastTime ?? ""}，共 ${bars.length} 根`,
      fetchedAt,
      bars,
      firstDate: bars[0]?.date ?? null,
      lastDate: last?.date ?? null,
      lastTime,
      isToday: last?.date === taipeiNowParts().today,
    };
  } catch (err) {
    return {
      ok: false,
      message: `短區間分時資料抓取失敗（${err instanceof Error ? err.message : String(err)}）；不以日線冒充短線，長期K線仍可看`,
      fetchedAt,
      bars: [],
      firstDate: null,
      lastDate: null,
      lastTime: null,
      isToday: false,
    };
  }
}
