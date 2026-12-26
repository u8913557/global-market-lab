import { type Ctx, z } from "./runtime";
import {
  alignSeries,
  buildHistory,
  fetchEtfBasics,
  type BeginnerLists,
  type HistStock,
  type YearBoards,
  yearCache,
  yearRowOut,
} from "./shared-market-boards";
import { loadMarket } from "./shared-market-runtime";
import {
  loadStockDayMonthStats,
  stockDayMonthIsComplete,
  type StockDayMonthStat,
} from "./shared-focus-market";
import * as schema from "./schema";
import { and, gte, inArray } from "drizzle-orm";
import { fetchStockDayMonth } from "./market-listed-bars";
import { computeInstData } from "./market-institutional-data";

export async function computeYearBoards(ctx: Ctx): Promise<YearBoards> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      coverage: 0,
      highs: [],
      lows: [],
    };
  }
  const latestIso = market.tradeDate;
  if (
    yearCache.current &&
    yearCache.current.key === latestIso &&
    Date.now() - yearCache.current.at < 6 * 60 * 60 * 1000
  ) {
    return yearCache.current.data;
  }
  // Candidates are picked from the FULL listed market (the 66-session
  // history's latest session): top 15 by trade value, top 15 gainers,
  // top 15 losers — not just the snapshot's top-10 lists. The page
  // states this coverage explicitly; it is not an all-stock scan
  // (per-stock 12-month fetches are the bottleneck).
  const candidates = new Map<string, { name: string; close: number }>();
  try {
    const sessions = await buildHistory(latestIso, ctx);
    const aligned = alignSeries(sessions);
    const latestIdx = sessions.length - 1;
    type Cand = { code: string; name: string; close: number; changePct: number; value: number };
    const all: Cand[] = [];
    for (const s of aligned.values()) {
      if (s.market !== "listed") continue;
      const pt = s.pts[latestIdx];
      if (!pt) continue;
      all.push({
        code: s.code,
        name: s.name,
        close: pt.close,
        changePct: pt.changePct,
        value: pt.value,
      });
    }
    const picks: Cand[] = [
      ...all.slice().sort((a, b) => b.value - a.value).slice(0, 15),
      ...all.slice().sort((a, b) => b.changePct - a.changePct).slice(0, 15),
      ...all.slice().sort((a, b) => a.changePct - b.changePct).slice(0, 15),
    ];
    for (const m of picks) {
      if (!candidates.has(m.code)) {
        candidates.set(m.code, { name: m.name, close: m.close });
      }
    }
  } catch {
    // History unavailable: fall back to the snapshot's top lists.
  }
  if (candidates.size === 0) {
    for (const m of [
      ...market.listed.valueTop,
      ...market.listed.up,
      ...market.listed.down,
    ]) {
      if (!candidates.has(m.code)) {
        candidates.set(m.code, { name: m.name, close: m.close });
      }
    }
  }
  const codes = [...candidates.keys()].slice(0, 45);
  const months: string[] = [];
  {
    const d = new Date(`${latestIso}T00:00:00`);
    for (let i = 0; i < 12; i++) {
      months.push(
        `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`,
      );
      d.setMonth(d.getMonth() - 1);
    }
  }
  // Stored-first (2026-12-23 入庫）: complete past months serve
  // from twse_daily_bars and are never refetched; only missing /
  // incomplete months and a stale current month download, and
  // every fetched month is stored for the next run.
  const bars = new Map<string, Array<{ date: string; high: number; low: number }>>();
  const pushBar = (code: string, date: string, high: number | null, low: number | null) => {
    if (high == null || low == null) return;
    const list = bars.get(code) ?? [];
    list.push({ date, high, low });
    bars.set(code, list);
  };
  const stats = await loadStockDayMonthStats(ctx, codes).catch(
    () => new Map<string, StockDayMonthStat>(),
  );
  const currentMonth = months[0] ?? "";
  const tasks: Array<{ code: string; month: string }> = [];
  for (const code of codes) {
    for (const month of months) {
      const stat = stats.get(`${code}:${month}`);
      const complete =
        month === currentMonth
          ? stat != null && Date.now() - stat.fetchedMs < 6 * 60 * 60 * 1000
          : stockDayMonthIsComplete(stat, month, {
              requireFetchedAfterMonthEnd: true,
            });
      if (!complete) tasks.push({ code, month });
    }
  }
  // Stored bars for every candidate in the window.
  try {
    const oldestMonth = months[months.length - 1] ?? "";
    const fromIso = `${oldestMonth.slice(0, 4)}-${oldestMonth.slice(4, 6)}-01`;
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          inArray(schema.twseDailyBars.code, codes),
          gte(schema.twseDailyBars.date, fromIso),
        ),
      );
    for (const r of rows) pushBar(r.code, r.date, r.high, r.low);
  } catch {
    // Store unreadable: fetched months below still serve.
  }
  const fetchedKeys = new Set<string>();
  for (let i = 0; i < tasks.length; i += 30) {
    const chunk = tasks.slice(i, i + 30);
    await Promise.all(
      chunk.map(async (t) => {
        const res = await fetchStockDayMonth(t.code, t.month, {
          ctx,
          retries: 0,
          timeoutMs: 12000,
        }).catch(() => null);
        if (!res?.ok) return;
        for (const b of res.bars) {
          const key = `${t.code}:${b.date}`;
          if (fetchedKeys.has(key)) continue;
          fetchedKeys.add(key);
          // Stored copy may already carry this date (incomplete
          // month refetch) — dedupe by date below via Map rebuild.
          pushBar(t.code, b.date, b.high, b.low);
        }
      }),
    );
  }
  for (const [code, list] of bars) {
    const byDate = new Map(list.map((b) => [b.date, b]));
    bars.set(code, [...byDate.values()]);
  }
  const highs: z.infer<typeof yearRowOut>[] = [];
  const lows: z.infer<typeof yearRowOut>[] = [];
  for (const code of codes) {
    const cand = candidates.get(code);
    const list = (bars.get(code) ?? []).filter((b) => b.date < latestIso);
    if (!cand || list.length < 100) continue;
    const yearHigh = Math.max(...list.map((b) => b.high));
    const yearLow = Math.min(...list.map((b) => b.low));
    const row = {
      code,
      name: cand.name,
      close: cand.close,
      yearHigh,
      yearLow,
      sessions: list.length,
    };
    if (cand.close >= yearHigh) highs.push(row);
    if (cand.close <= yearLow) lows.push(row);
  }
  highs.sort(
    (a, b) => b.close / (b.yearHigh ?? 1) - a.close / (a.yearHigh ?? 1),
  );
  lows.sort((a, b) => a.close / (a.yearLow ?? 1) - b.close / (b.yearLow ?? 1));
  const result: YearBoards = {
    ok: true,
    message: "一年新高／新低已比對",
    tradeDate: latestIso,
    coverage: codes.length,
    highs: highs.slice(0, 12),
    lows: lows.slice(0, 12),
  };
  yearCache.current = { key: latestIso, at: Date.now(), data: result };
  return result;
}

export async function computeBeginnerLists(ctx: Ctx): Promise<BeginnerLists> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      longEtfs: [],
      shortPicks: [],
    };
  }
  const latestIso = market.tradeDate;
  const sessions = await buildHistory(latestIso, ctx);
  const aligned = alignSeries(sessions);
  const etfBasics = await fetchEtfBasics().catch(() => null);
  const latestIdx = sessions.length - 1;

  const longEtfs: BeginnerLists["longEtfs"] = [];
  for (const s of aligned.values()) {
    if (s.market !== "listed" || !s.code.startsWith("00")) continue;
    const atPt = s.pts[latestIdx];
    if (!atPt) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 40) continue;
    const last20 = pts.slice(-20);
    const avgValue = last20.reduce((sum, p) => sum + p.value, 0) / last20.length;
    const backIdx = Math.max(0, pts.length - 61);
    const base = pts[backIdx];
    if (!base || base.close <= 0) continue;
    let peak = pts[0]?.close ?? 0;
    let maxDd = 0;
    for (const p of pts) {
      if (p.close > peak) peak = p.close;
      if (peak > 0) maxDd = Math.min(maxDd, ((p.close - peak) / peak) * 100);
    }
    longEtfs.push({
      code: s.code,
      name: s.name,
      close: atPt.close,
      changePct: atPt.changePct,
      avgValueYi: Math.round((avgValue / 1e8) * 100) / 100,
      scaleYi: (() => {
        const units = etfBasics?.map.get(s.code);
        return units != null
          ? Math.round(((units * atPt.close) / 1e8) * 100) / 100
          : null;
      })(),
      retPct: Math.round(((atPt.close / base.close) - 1) * 10000) / 100,
      retSessions: pts.length - 1 - backIdx,
      maxDrawdownPct: Math.round(maxDd * 100) / 100,
    });
  }
  longEtfs.sort((a, b) => b.avgValueYi - a.avgValueYi);

  const inst = await computeInstData(latestIso);
  const shortPicks: BeginnerLists["shortPicks"] = [];
  for (const row of inst.all) {
    if (row.streakBuy < 3) continue;
    const s = aligned.get(`${row.market}:${row.code}`);
    if (!s) continue;
    const atPt = s.pts[latestIdx];
    if (!atPt || atPt.close < 10) continue;
    const pts = s.pts.filter((p): p is HistStock => p != null);
    if (pts.length < 61) continue;
    const last20 = pts.slice(-20);
    const avgValue = last20.reduce((sum, p) => sum + p.value, 0) / last20.length;
    if (avgValue < 5e7) continue;
    const ma20 = last20.reduce((sum, p) => sum + p.close, 0) / 20;
    const ma60 = pts.slice(-60).reduce((sum, p) => sum + p.close, 0) / 60;
    if (!(atPt.close > ma20 && atPt.close > ma60)) continue;
    shortPicks.push({
      code: row.code,
      name: row.name,
      market: row.market,
      close: atPt.close,
      changePct: atPt.changePct,
      streak: row.streakBuy,
      avgValueYi: Math.round((avgValue / 1e8) * 100) / 100,
      ma20: Math.round(ma20 * 100) / 100,
      ma60: Math.round(ma60 * 100) / 100,
    });
  }
  shortPicks.sort((a, b) => b.streak - a.streak || b.avgValueYi - a.avgValueYi);

  const latest = sessions[latestIdx];
  return {
    ok: true,
    message: "新手名單已計算",
    tradeDate: latest?.date ?? latestIso,
    longEtfs: longEtfs.slice(0, 10),
    shortPicks: shortPicks.slice(0, 15),
  };
}
