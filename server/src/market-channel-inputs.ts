import { type Ctx } from "./runtime";
import {
  CHANNEL_00631L_SPLIT_DATE,
  CHANNEL_00631L_SPLIT_RATIO,
  channelSignalCache,
  computeChannelSignal,
  stockDayCloseCache,
  type ChannelSignal,
} from "./shared-simulation-engine";
import { taipeiNowParts } from "./shared-market-runtime";
import { fetchIndexOhlcWindow } from "./shared-backtest-model";
import { isoAddDays } from "./shared-etf-history";
import { storeCtx } from "./action-context";
import * as schema from "./schema";
import { and, eq, gte } from "drizzle-orm";
import { loadStockDayMonthStats, stockDayMonthIsComplete } from "./shared-focus-market";
import { cacheGet, cacheSet } from "./shared-international";
import { fetchStockDayMonth } from "./market-listed-bars";

export async function loadChannelSignal(ctx: Ctx): Promise<ChannelSignal | null> {
  if (
    channelSignalCache.current &&
    Date.now() - channelSignalCache.current.at < 10 * 60 * 1000
  ) {
    return channelSignalCache.current.signal;
  }
  const today = taipeiNowParts().today;
  // ~4 years of sessions: the report notes 36 months reproduce the
  // full-history signal exactly; 4 years leaves margin.
  const rows = await fetchIndexOhlcWindow(ctx, isoAddDays(today, -1460), today);
  // Only completed sessions count: today's row appears in the
  // MI_5MINS_HIST table after the close, but guard anyway so a
  // pre-close read never signals on an unfinished session.
  const nowMinutes = taipeiNowParts().minutes;
  const completed = rows.filter(
    (r) => r.date < today || nowMinutes >= 13 * 60 + 30,
  );
  const signal = computeChannelSignal(completed);
  if (signal) channelSignalCache.current = { at: Date.now(), signal };
  return signal;
}

export async function fetchStockDayCloses(
  symbol: string,
  months: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const apply = (iso: string, close: number) => {
    out.set(
      iso,
      symbol === "00631L" && iso < CHANNEL_00631L_SPLIT_DATE
        ? close / CHANNEL_00631L_SPLIT_RATIO
        : close,
    );
  };
  // Stored-first (2026-12-23 入庫）: complete past months serve
  // from twse_daily_bars; only missing/incomplete months and a
  // stale current month download (and are stored).
  const ctx = storeCtx();
  const currentMonth = taipeiNowParts().today.slice(0, 7).replace("-", "");
  let monthsToFetch = months;
  if (ctx && months.length > 0) {
    try {
      const sorted = [...months].sort();
      const oldest = sorted[0] ?? "";
      const fromIso = `${oldest.slice(0, 4)}-${oldest.slice(4, 6)}-01`;
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.twseDailyBars)
        .where(
          and(
            eq(schema.twseDailyBars.code, symbol),
            gte(schema.twseDailyBars.date, fromIso),
          ),
        );
      const wanted = new Set(months);
      for (const r of rows) {
        if (wanted.has(r.date.slice(0, 7).replace("-", ""))) {
          apply(r.date, r.close);
        }
      }
      const stats = await loadStockDayMonthStats(ctx, [symbol]);
      monthsToFetch = months.filter((month) => {
        const stat = stats.get(`${symbol}:${month}`);
        if (month === currentMonth) {
          return !(stat && Date.now() - stat.fetchedMs < 10 * 60 * 1000);
        }
        return !stockDayMonthIsComplete(stat, month, {
          requireFetchedAfterMonthEnd: true,
        });
      });
    } catch {
      monthsToFetch = months;
    }
  }
  await Promise.all(
    monthsToFetch.map(async (month) => {
      const key = `${symbol}:${month}`;
      const hit = cacheGet(stockDayCloseCache, key);
      if (hit && Date.now() - hit.at < 10 * 60 * 1000) {
        for (const [d, c] of hit.closes) out.set(d, c);
        return;
      }
      const closes = new Map<string, number>();
      const res = await fetchStockDayMonth(symbol, month, {
        ctx: ctx ?? undefined,
        retries: 0,
        timeoutMs: 15000,
      }).catch(() => null);
      if (res?.ok) {
        for (const b of res.bars) {
          const v =
            symbol === "00631L" && b.date < CHANNEL_00631L_SPLIT_DATE
              ? b.close / CHANNEL_00631L_SPLIT_RATIO
              : b.close;
          closes.set(b.date, v);
        }
      }
      if (closes.size > 0) {
        cacheSet(stockDayCloseCache, key, { at: Date.now(), closes }, 500);
      }
      for (const [d, c] of closes) out.set(d, c);
    }),
  );
  return out;
}
