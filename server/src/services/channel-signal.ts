// services/channel-signal — 轉折通道訊號與通道帳戶資料 helper
// （P2 自 sim-trading 抽出，修正邊界錯位：通道訊號原本住在模擬
// 交易帳戶模組，channel.ts/作戰室/路由都得反向 import sim-trading；
// 抽出後相依單向 channel-signal ← channel/sim-trading/war-room）。
import * as schema from "../schema";
import { atrColumn, channelVoteTarget } from "../engine";
import { type Ctx } from "../runtime";
import { and, eq, gte } from "drizzle-orm";
import { isoAddDays } from "../shared-etf-history";
import { storeCtx } from "../action-context";
import { taipeiNowParts } from "../shared-market-runtime";
import {
  CHANNEL_TARGET_BEARISH,
  CHANNEL_TARGET_BULLISH,
  TW_SESSION_CLOSE_MIN,
} from "../shared/constants";
import { cacheGet, cacheSet } from "../shared-international";
import { fetchStockDayMonth } from "../market-listed-bars";
import { loadStockDayMonthStats, stockDayMonthIsComplete } from "../shared-focus-market";
import { fetchIndexOhlcWindow } from "../shared-backtest-model";

// ---------------------------------------------------------------------------
// 轉折通道 paper account (added 2026-12-13) — the ninth sim ledger,
// following 陳柊豪's shared 台股轉折通道策略 report
// (MANUAL_SUMMARY_v2.md, shared 2026-12-12). Signal, computed once
// per session after the close from the TAIEX daily OHLC history
// (index_history, TWSE MI_5MINS_HIST — the same durable cache the
// backtest engine reads):
//   - Log prices throughout. TR = max(ln(H/L), |ln(H/prevC)|,
//     |ln(L/prevC)|); ATR = 14-day mean of TR.
//   - Pivot confirmation (threshold k): while tracking up,
//     remember the highest close; a close retracing more than
//     kxATR (log) from it confirms that high and flips tracking
//     down (and the mirror image for lows).
//   - Channel: upper = last confirmed high, lower = last confirmed
//     low, S = exp((ln upper + ln lower) / 2).
//   - State: inside the channel the target follows S's last redraw
//     direction (S up -> 1.5x, S down -> 0.5x); a close above the
//     upper bound is an up-breakout (1.5x) until the next high
//     confirms and S redraws; a close below the lower bound is a
//     down-breakout (0.5x) until the next low confirms.
// Signal rule versions: a single k=3 machine set the target until
// the 2026-12-18 session. From the 2026-12-21 close (user
// decision that day after the close, before the next session's
// adjustment — 「我們也改五 k 投票版」, following 柊豪's switch to
// the same version) the target comes from the five-k vote:
// k = 1.5 / 2 / 2.5 / 3 / 4 independent state machines on the
// same ATR 14, >= 3 bullish votes -> 1.5x, <= 2 -> 0.5x (the
// variant validated 2026-12-13: 2026-12-18 was 1/5 bullish,
// reproduced exactly by this computation; 2026-12-21 flipped to
// 3/5). Days before the switch keep their k=3 target, switches
// and segments — history is never recomputed under the new rule,
// and the 2026-12-21 signal lock, written under k=3 before the
// decision, stays frozen and labelled k3 (locks from 2026-12-22
// record the vote). The displayed channel bounds / S / tracking
// candidate are the k=3 machine's, labelled the reference
// channel; each voter's own bounds travel in `voters`.
// Verified 2026-12-13 against the report (k=3): 2026-12-11 close
// 36,814.39, channel 36,033 / 38,922 / 42,043, target 0.5x.
// Execution: the closing batch (refreshDataBatch batch="closing",
// weekday 14:20) adjusts the account at each session's close
// toward the target set by the PREVIOUS session's signal (the
// opening allocation at the 2026-12-11 close uses that close's own
// 0.5x target, per the pinned opening state), rebalancing only
// when the actual multiple deviates from target by more than 0.1.
// 1.5x = 50% 0050 + 50% 00631L; 0.5x = 50% 0050 + 50% cash.
// Execution / valuation prices for both ETFs are TWSE STOCK_DAY
// closes; 00631L pre-2026-03-31 closes are restated for its
// 1-for-22 split. Costs follow the other sim accounts (real-mode:
// commission 0.1425% x 0.6, min NT$20; ETF sell tax 0.1%), plus
// (added 2026-12-13, REPORT.md §8) a fixed 5 bps slippage on
// every rebalance leg: buys execute at close x 1.0005, sells at
// close x 0.9995, and the slippage cost is recorded per trade
// separately from commission (sim_trades reference_price /
// slippage_bps / slippage_amount). The pinned 2026-12-11 opening
// allocation predates the slippage assumption and is not
// rewritten. Each session's signal is locked after its close into
// sim_channel_signal_locks from go-live (2026-12-14) onward,
// accumulating daily for a review after half a year; no
// historical backfill is imported.
// Paper simulation only — no trading advice.
// ---------------------------------------------------------------------------

export const CHANNEL_KEY = "channel";

const CHANNEL_ATR_DAYS = 14;

// Five-k vote (from the 2026-12-21 signal): five independent
// pivot-confirmation machines on the same ATR; the k=3 machine
// doubles as the displayed reference channel.
export const CHANNEL_KS = [1.5, 2, 2.5, 3, 4];

export const CHANNEL_REFERENCE_K = 3;

export const CHANNEL_VOTE_START = "2026-12-21";

// 00631L 1-for-22 split effective date (see the corporate-actions
// seed): STOCK_DAY closes before it are on the pre-split scale.
const CHANNEL_00631L_SPLIT_DATE = "2026-03-31";

const CHANNEL_00631L_SPLIT_RATIO = 22;


type ChannelVoterState = {
  k: number;
  lower: number;
  mid: number;
  upper: number;
  mode: "in" | "upbreak" | "downbreak";
  target: number;
  tracking: "up" | "down";
  candidate: number;
  candidateDate: string;
};


export type ChannelDayState = {
  date: string;
  close: number;
  atr: number;
  // k=3 reference channel bounds / S / tracking candidate.
  lower: number;
  mid: number;
  upper: number;
  mode: "in" | "upbreak" | "downbreak";
  // Effective target under the rule in force that day.
  target: number;
  tracking: "up" | "down";
  candidate: number;
  candidateDate: string;
  // Rule in force ("k3" before CHANNEL_VOTE_START, else "vote5"),
  // the k=3 machine's own target, the bullish vote count, the
  // vote's target, and every ready voter's state.
  rule: "k3" | "vote5";
  k3Target: number;
  votes: number;
  voteTarget: number;
  voters: ChannelVoterState[];
};


export type ChannelSignal = {
  days: ChannelDayState[];
  latest: ChannelDayState;
  switches: Array<{
    date: string;
    to: number;
    close: number;
    rule: "k3" | "vote5";
    votes: number;
  }>;
};


/** Pure channel-signal computation over TAIEX daily OHLC rows
 *  (ascending): the five k machines run in parallel on one ATR
 *  series. Days before the k=3 reference channel exists (warmup)
 *  carry no state and are omitted. The effective target follows
 *  k=3 before CHANNEL_VOTE_START and the five-k vote from then
 *  on, so pre-switch history, switches and segments are exactly
 *  what the account actually ran. */
function computeChannelSignal(
  rows: Array<{ date: string; high: number; low: number; close: number }>,
): ChannelSignal | null {
  // 轉折通道 ATR14: simple 14-day mean of LOG true ranges (ratio),
  // first bar included — the single engine ATR under its
  // "sma-log-incl-first" semantics, numerically identical to the
  // historical inline loop (判讀數值不變；與 Wilder 價格單位的
  // ATR14 是不同量，見 engine.ts atrColumn 說明）.
  const atrCol = atrColumn(
    Float64Array.from(rows, (r) => r.high),
    Float64Array.from(rows, (r) => r.low),
    Float64Array.from(rows, (r) => r.close),
    CHANNEL_ATR_DAYS,
    "sma-log-incl-first",
  );
  const atrOf = (i: number): number | null => {
    const v = atrCol[i] ?? NaN;
    return Number.isFinite(v) ? v : null;
  };

  type Machine = {
    k: number;
    tracking: "up" | "down";
    candidate: number;
    candidateDate: string;
    upper: number | null;
    lower: number | null;
    mid: number | null;
    mode: ChannelVoterState["mode"];
    target: number | null;
  };
  const machines: Machine[] = CHANNEL_KS.map((k) => ({
    k,
    tracking: "up",
    candidate: rows[0]?.close ?? 0,
    candidateDate: rows[0]?.date ?? "",
    upper: null,
    lower: null,
    mid: null,
    mode: "in",
    target: null,
  }));
  const days: ChannelDayState[] = [];
  const switches: ChannelSignal["switches"] = [];
  let prevTarget: number | null = null;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const atr = atrOf(i);
    if (!r || atr == null) continue;
    for (const m of machines) {
      const thr = m.k * atr;
      let confirmed = false;
      if (m.tracking === "up") {
        if (r.close > m.candidate) {
          m.candidate = r.close;
          m.candidateDate = r.date;
        }
        if (Math.log(m.candidate / r.close) > thr) {
          m.upper = m.candidate;
          m.tracking = "down";
          m.candidate = r.close;
          m.candidateDate = r.date;
          confirmed = true;
        }
      } else {
        if (r.close < m.candidate) {
          m.candidate = r.close;
          m.candidateDate = r.date;
        }
        if (Math.log(r.close / m.candidate) > thr) {
          m.lower = m.candidate;
          m.tracking = "up";
          m.candidate = r.close;
          m.candidateDate = r.date;
          confirmed = true;
        }
      }
      if (confirmed && m.upper != null && m.lower != null) {
        const newMid = Math.exp((Math.log(m.upper) + Math.log(m.lower)) / 2);
        if (m.mid != null && newMid !== m.mid) {
          m.mode = "in";
          m.target =
            newMid > m.mid
              ? CHANNEL_TARGET_BULLISH
              : CHANNEL_TARGET_BEARISH;
        }
        m.mid = newMid;
      }
      if (m.upper != null && m.lower != null && m.mid != null) {
        if (r.close > m.upper && m.mode !== "upbreak") {
          m.mode = "upbreak";
          m.target = CHANNEL_TARGET_BULLISH;
        } else if (r.close < m.lower && m.mode !== "downbreak") {
          m.mode = "downbreak";
          m.target = CHANNEL_TARGET_BEARISH;
        }
      }
    }
    const ref = machines.find((m) => m.k === CHANNEL_REFERENCE_K);
    if (
      !ref ||
      ref.upper == null ||
      ref.lower == null ||
      ref.mid == null ||
      ref.target == null
    ) {
      continue;
    }
    const voters: ChannelVoterState[] = machines.flatMap((m) =>
      m.upper != null && m.lower != null && m.mid != null && m.target != null
        ? [
            {
              k: m.k,
              lower: m.lower,
              mid: m.mid,
              upper: m.upper,
              mode: m.mode,
              target: m.target,
              tracking: m.tracking,
              candidate: m.candidate,
              candidateDate: m.candidateDate,
            },
          ]
        : [],
    );
    // Until all five machines have a channel (warmup), the vote
    // is not formed and falls back to the k=3 target; by the vote
    // era all five are long since ready. (engine.channelVoteTarget)
    const { votes, voteTarget } = channelVoteTarget(
      voters.map((v) => v.target),
      ref.target,
      CHANNEL_KS.length,
    );
    const rule: ChannelDayState["rule"] =
      r.date >= CHANNEL_VOTE_START ? "vote5" : "k3";
    const target = rule === "vote5" ? voteTarget : ref.target;
    if (prevTarget != null && target !== prevTarget) {
      switches.push({ date: r.date, to: target, close: r.close, rule, votes });
    }
    prevTarget = target;
    days.push({
      date: r.date,
      close: r.close,
      atr,
      lower: ref.lower,
      mid: ref.mid,
      upper: ref.upper,
      mode: ref.mode,
      target,
      tracking: ref.tracking,
      candidate: ref.candidate,
      candidateDate: ref.candidateDate,
      rule,
      k3Target: ref.target,
      votes,
      voteTarget,
      voters,
    });
  }
  const latest = days[days.length - 1];
  if (!latest) return null;
  return { days, latest, switches };
}


// In-process cache: the signal only changes after a close, and the
// index window read refreshes the current month from TWSE, so page
// opens reuse a 10-minute-old computation.
let channelSignalCache: { at: number; signal: ChannelSignal } | null = null;


export async function loadChannelSignal(ctx: Ctx): Promise<ChannelSignal | null> {
  if (
    channelSignalCache &&
    Date.now() - channelSignalCache.at < 10 * 60 * 1000
  ) {
    return channelSignalCache.signal;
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
    (r) => r.date < today || nowMinutes >= TW_SESSION_CLOSE_MIN,
  );
  const signal = computeChannelSignal(completed);
  if (signal) channelSignalCache = { at: Date.now(), signal };
  return signal;
}


// STOCK_DAY closes for the channel account's two ETFs, fetched per
// month on demand and cached in-process. 00631L closes before its
// 2026-03-31 1-for-22 split are divided by 22 (restated onto the
// post-split scale); 0050 closes are as traded.
const stockDayCloseCache = new Map<
  string,
  { at: number; closes: Map<string, number> }
>();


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


export function monthsCovering(fromIso: string, toIso: string): string[] {
  const months: string[] = [];
  const cursor = new Date(`${fromIso.slice(0, 7)}-01T00:00:00`);
  const endYm = toIso.slice(0, 7);
  while (true) {
    const ym = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
    if (ym > endYm) break;
    months.push(ym.replace("-", ""));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return months;
}


export async function loadChannelStateRow(
  ctx: Ctx,
  era: number,
): Promise<typeof schema.simChannelState.$inferSelect | null> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.simChannelState)
    .where(
      and(
        eq(schema.simChannelState.accountKey, CHANNEL_KEY),
        eq(schema.simChannelState.era, era),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}


export async function saveChannelState(
  ctx: Ctx,
  era: number,
  signal: ChannelSignal,
  patch: { lastProcessedDate?: string; appliedTarget?: number },
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const s = signal.latest;
  const values = {
    accountKey: CHANNEL_KEY,
    era,
    lastProcessedDate: patch.lastProcessedDate ?? null,
    appliedTarget: patch.appliedTarget ?? null,
    signalDate: s.date,
    signalTarget: s.target,
    channelLower: s.lower,
    channelMid: s.mid,
    channelUpper: s.upper,
    indexClose: s.close,
    atr: s.atr,
    tracking: s.tracking,
    candidate: s.candidate,
    candidateDate: s.candidateDate,
    mode: s.mode,
    signalRule: s.rule,
    bullishVotes: s.votes,
    votesJson: JSON.stringify(s.voters),
    lastSwitchDate:
      signal.switches[signal.switches.length - 1]?.date ?? null,
    switchesJson: JSON.stringify(signal.switches.slice(-20)),
    updatedAt: new Date(),
  };
  const existing = await loadChannelStateRow(ctx, era);
  if (existing) {
    await db
      .update(schema.simChannelState)
      .set({
        ...values,
        // Never move the execution ledger backwards.
        lastProcessedDate:
          patch.lastProcessedDate != null &&
          (existing.lastProcessedDate == null ||
            patch.lastProcessedDate > existing.lastProcessedDate)
            ? patch.lastProcessedDate
            : existing.lastProcessedDate,
        appliedTarget: patch.appliedTarget ?? existing.appliedTarget,
      })
      .where(eq(schema.simChannelState.id, existing.id));
  } else {
    await db
      .insert(schema.simChannelState)
      .values(values)
      .onConflictDoNothing();
  }
}
