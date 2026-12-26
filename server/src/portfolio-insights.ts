import { heldCodes as activeCodes } from "./services/universe";
import {
  daily,
  labels as methodNames,
} from "./strategy-registry";
import { ACCOUNT_1_LABEL, ACCOUNT_2_LABEL } from "./account-labels";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import { askAnswerNumbersOk } from "./market-ai-analysis";
import { buildTwSignalLights } from "./market-signal-analysis";
import { dirText } from "./market-report-inputs";
import { fetchTwYearBars } from "./market-taiwan-bars";
import { loadFocusDetail } from "./market-focus-detail";
import { loadIndexChart } from "./market-index-chart";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import {
  gradeOutcome,
} from "./shared-prediction-engine";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
} from "drizzle-orm";
import {
  ensureCorporateActions,
  getCorporateActions,
} from "./shared-backtest-model";
import {
  type UsYearBar,
} from "./shared-international";
import {
  NAME_BY_SYMBOL,
  brokerAccountLabel,
  latestQuoteBySymbol,
  loadMantraStats,
  loadMarket,
  personalAccountBases,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  REAL_HOLDINGS,
  REAL_HOLDINGS_2,
} from "./real-holdings";
import { adjustPosition } from "./real-holdings-logic";
import {
  loadDividendReceipts,
} from "./shared-focus-market";
import {
  ensureKnownCalendarEvents,
  loadCalendar,
} from "./shared-market-boards";
import {
  loadFocusFundamentals,
  loadFocusTwseExtras,
} from "./shared-fundamentals";

// --- 八法共識分析 (added 2026-12-12) -------------------------------------
// Data inventory (verified against the live tables, not assumed):
//   方法1 gp      market_predictions   daily preliminary/final locks, graded
//   方法2 口訣    days + mantra_stats  intraday matched-scenario text +
//                 per-mantra outcomes; NO single pre-open locked direction,
//                 so it cannot vote without mixing in intraday information
//                 — excluded from the daily consensus, reason shown on card
//   方法3 tech    method_predictions   daily locks, graded
//   方法4 arima   method_predictions   daily locks, graded
//   方法5 lstm    method_predictions   daily locks, graded
//   方法6 weekly  weekly_predictions   WEEKLY track — never merged into the
//                 daily consensus; latest week shown on its own line
//   方法7 hht     method_predictions   daily locks, graded (since 2026-12-09)
//   方法8 bbands  method_predictions   daily locks, graded (since 2026-12-10)
// Daily consensus therefore votes with the six daily structured tracks
// (1/3/4/5/7/8) on their FINAL （定案 07:30) locks — the same graded record
// the 成績 page tallies. Methods joined on different dates, so early days
// have fewer voters; stats group by (voter count × consensus strength) and
// the card also reports the all-six intersection day count for reconciliation.
// Scoring reuses gradeOutcome (±0.3% flat band; flat on either side =
// unclear). Regime （市況） uses only data known before the target session:
// the prior session's close vs its 20-session mean (bias > +1% 多頭,
// < −1% 空頭， otherwise 盤整）, from the cached FMTQIK index history.
// Read-only: no backtest is rerun, only stored locks/grades are aggregated.

type ConsensusMethodKey = "gp" | "tech" | "arima" | "lstm" | "hht" | "bbands";
type ConsensusDirection = "up" | "down" | "flat";

const CONSENSUS_METHODS: Array<{ key: ConsensusMethodKey; label: string }> = daily.map(m => ({key:m.key, label:methodNames[m.key]}));

type ConsensusVote = {
  method: ConsensusMethodKey;
  direction: ConsensusDirection;
  probability: number | null;
  outcome: "right" | "wrong" | "unclear" | null;
  actualChangePct: number | null;
};

function asDirection(value: string): ConsensusDirection | null {
  return value === "up" || value === "down" || value === "flat"
    ? value
    : null;
}

function consensusOf(votes: ConsensusVote[]): {
  direction: ConsensusDirection | null;
  count: number;
  pct: number;
  tied: boolean;
} {
  const counts: Record<ConsensusDirection, number> = {
    up: 0,
    down: 0,
    flat: 0,
  };
  for (const v of votes) counts[v.direction] += 1;
  const top = Math.max(counts.up, counts.down, counts.flat);
  const leaders = (Object.keys(counts) as ConsensusDirection[]).filter(
    (d) => counts[d] === top,
  );
  return {
    direction: leaders.length === 1 ? (leaders[0] ?? null) : null,
    count: top,
    pct: votes.length > 0 ? Math.round((top / votes.length) * 1000) / 10 : 0,
    tied: leaders.length > 1,
  };
}

function consensusBucket(
  voters: number,
  topCount: number,
  tied: boolean,
): { key: string; label: string } {
  if (tied || topCount / voters < 0.6)
    return { key: "split", label: "分歧（多數未達六成或並列）" };
  if (topCount === voters) return { key: "unanimous", label: "全體一致" };
  if (topCount === voters - 1) return { key: "minus-one", label: "少一票" };
  return { key: "sixty", label: "六成以上（未達少一票）" };
}

const consensusVoteOut = z.object({
  method: z.string(),
  label: z.string(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  probability: z.number().nullable(),
});

export const consensusResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  inventory: z.array(
    z.object({
      method: z.string(),
      label: z.string(),
      table: z.string(),
      included: z.boolean(),
      reason: z.string(),
      firstDate: z.string().nullable(),
      lastDate: z.string().nullable(),
      lockRows: z.number(),
      gradedFinalDays: z.number(),
    }),
  ),
  latest: z
    .object({
      date: z.string(),
      kind: z.enum(["preliminary", "final"]),
      votes: z.array(consensusVoteOut),
      voterCount: z.number(),
      consensusDirection: z.enum(["up", "down", "flat"]).nullable(),
      consensusCount: z.number(),
      consensusPct: z.number(),
      tied: z.boolean(),
    })
    .nullable(),
  weeklyLatest: z
    .object({
      targetWeekEnd: z.string(),
      rows: z.array(
        z.object({
          windowDays: z.number(),
          direction: z.string(),
          expectedPct: z.number(),
          outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
        }),
      ),
    })
    .nullable(),
  stats: z.object({
    totalDays: z.number(),
    intersectionDays: z.number(),
    firstDate: z.string().nullable(),
    lastDate: z.string().nullable(),
    groups: z.array(
      z.object({
        voters: z.number(),
        bucket: z.string(),
        label: z.string(),
        samples: z.number(),
        right: z.number(),
        wrong: z.number(),
        unclear: z.number(),
        hitRate: z.number().nullable(),
        avgChangePct: z.number().nullable(),
        avgAbsChangePct: z.number().nullable(),
        insufficient: z.boolean(),
      }),
    ),
  }),
  timeline: z.array(
    z.object({
      date: z.string(),
      kind: z.enum(["preliminary", "final"]),
      votes: z.array(consensusVoteOut),
      voterCount: z.number(),
      consensusDirection: z.enum(["up", "down", "flat"]).nullable(),
      consensusCount: z.number(),
      consensusPct: z.number(),
      tied: z.boolean(),
      actualChangePct: z.number().nullable(),
      outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
      regime: z.enum(["bull", "bear", "range"]).nullable(),
    }),
  ),
  regimes: z.array(
    z.object({
      regime: z.enum(["bull", "bear", "range"]),
      label: z.string(),
      days: z.number(),
      insufficient: z.boolean(),
      methods: z.array(
        z.object({
          method: z.string(),
          label: z.string(),
          samples: z.number(),
          right: z.number(),
          wrong: z.number(),
          unclear: z.number(),
          hitRate: z.number().nullable(),
          insufficient: z.boolean(),
        }),
      ),
    }),
  ),
  regimeUnknownDays: z.number(),
});

export type ConsensusOut = z.infer<typeof consensusResponse>;

export async function loadConsensus(ctx: Ctx): Promise<ConsensusOut> {
  const db = ctx.db<typeof schema>();
  const [gpRows, methodRows, dayRows, weeklyRows] = await Promise.all([
    db.select().from(schema.marketPredictions),
    db.select().from(schema.methodPredictions),
    db.select().from(schema.days),
    db.select().from(schema.weeklyPredictions),
  ]);
  const history = (await loadSharedMarketSnapshot().catch(() => null))?.indexHistory ?? [];

  // Unified daily lock rows for the six voting tracks.
  type LockRow = {
    method: ConsensusMethodKey;
    date: string;
    kind: "preliminary" | "final";
    direction: ConsensusDirection | null;
    probability: number | null;
    outcome: "right" | "wrong" | "unclear" | null;
    actualChangePct: number | null;
    dataQuality: string | null;
  };
  const locks: LockRow[] = [
    ...gpRows.map((r) => ({
      method: "gp" as const,
      date: r.date,
      kind: r.kind,
      direction: asDirection(r.direction),
      probability: r.probability,
      outcome: r.outcome,
      actualChangePct: r.actualChangePct,
      dataQuality: null,
    })),
    ...methodRows.map((r) => ({
      method: r.method as ConsensusMethodKey,
      date: r.date,
      kind: r.kind,
      direction: asDirection(r.direction),
      probability: r.probability,
      outcome: r.outcome,
      actualChangePct: r.actualChangePct,
      dataQuality: r.dataQuality ?? null,
    })),
  ].filter((r) => CONSENSUS_METHODS.some((m) => m.key === r.method));

  const dateRange = (dates: string[]) =>
    dates.length > 0
      ? {
          firstDate: dates.reduce((a, b) => (a < b ? a : b)),
          lastDate: dates.reduce((a, b) => (a > b ? a : b)),
        }
      : { firstDate: null, lastDate: null };

  const inventory: ConsensusOut["inventory"] = CONSENSUS_METHODS.map((m) => {
    const rows = locks.filter((r) => r.method === m.key);
    return {
      method: m.key,
      label: m.label,
      table: m.key === "gp" ? "market_predictions" : "method_predictions",
      included: true,
      reason: "每日定案鎖定方向＋收盤計分，納入日共識投票",
      ...dateRange(rows.map((r) => r.date)),
      lockRows: rows.length,
      gradedFinalDays: rows.filter(
        (r) => r.kind === "final" && r.outcome != null && !r.dataQuality,
      ).length,
    };
  });
  // 方法2 / 方法6 sit between the daily tracks in method-number order.
  inventory.splice(1, 0, {
    method: "mantra",
    label: methodNames.mantra,
    table: "days＋mantra_stats",
    included: false,
    reason:
      "盤中情境判斷的文字紀錄（matched scenario＋收盤 verdict），沒有單一盤前鎖定方向；納入投票會混入盤中已發生的走勢，故排除",
    ...dateRange(dayRows.map((r) => r.date)),
    lockRows: dayRows.length,
    gradedFinalDays: dayRows.filter((r) => r.verdict.trim() !== "").length,
  });
  inventory.splice(5, 0, {
    method: "weekly",
    label: methodNames.weekly,
    table: "weekly_predictions",
    included: false,
    reason: "週頻率（每週五鎖定下週方向），不併入日共識，另列本週預測",
    ...dateRange(weeklyRows.map((r) => r.targetWeekEnd)),
    lockRows: weeklyRows.length,
    gradedFinalDays: weeklyRows.filter((r) => r.outcome != null).length,
  });

  // Regime per target date from the prior session only (no look-ahead).
  const regimeOf = (date: string): "bull" | "bear" | "range" | null => {
    const idx = history.findIndex((h) => h.date >= date);
    const priorIdx = idx === -1 ? history.length - 1 : idx - 1;
    if (priorIdx < 19) return null;
    const prior = history[priorIdx];
    if (!prior || prior.date >= date) return null;
    const window = history.slice(priorIdx - 19, priorIdx + 1);
    if (window.length < 20) return null;
    const ma20 = window.reduce((s, h) => s + h.close, 0) / 20;
    const bias = (prior.close / ma20 - 1) * 100;
    return bias > 1 ? "bull" : bias < -1 ? "bear" : "range";
  };

  const votesFor = (date: string, kind: "preliminary" | "final") =>
    CONSENSUS_METHODS.map((m) => {
      const row = locks.find(
        (r) =>
          r.method === m.key &&
          r.date === date &&
          r.kind === kind &&
          !r.dataQuality &&
          r.direction != null,
      );
      return { meta: m, row: row ?? null };
    });

  const voteOut = (
    entries: ReturnType<typeof votesFor>,
  ): z.infer<typeof consensusVoteOut>[] =>
    entries.map(({ meta, row }) => ({
      method: meta.key,
      label: meta.label,
      direction: row?.direction ?? null,
      probability: row?.probability ?? null,
    }));

  const presentVotes = (
    entries: ReturnType<typeof votesFor>,
  ): ConsensusVote[] =>
    entries.flatMap(({ meta, row }) =>
      row && row.direction
        ? [
            {
              method: meta.key,
              direction: row.direction,
              probability: row.probability,
              outcome: row.outcome,
              actualChangePct: row.actualChangePct,
            },
          ]
        : [],
    );

  // Graded final days: the statistics base. A day counts when at least one
  // voting track has a graded final lock that day; voter count varies
  // because 方法7/8 joined later.
  const gradedDates = [
    ...new Set(
      locks
        .filter((r) => r.kind === "final" && r.outcome != null && !r.dataQuality)
        .map((r) => r.date),
    ),
  ].sort();

  type DayConsensus = {
    date: string;
    votes: ConsensusVote[];
    direction: ConsensusDirection | null;
    count: number;
    pct: number;
    tied: boolean;
    actualChangePct: number | null;
    outcome: "right" | "wrong" | "unclear" | null;
    regime: "bull" | "bear" | "range" | null;
  };
  const gradedDays: DayConsensus[] = gradedDates.map((date) => {
    const votes = presentVotes(votesFor(date, "final")).filter(
      (v) => v.outcome != null,
    );
    const c = consensusOf(votes);
    const actual =
      votes.find((v) => v.actualChangePct != null)?.actualChangePct ?? null;
    return {
      date,
      votes,
      direction: c.direction,
      count: c.count,
      pct: c.pct,
      tied: c.tied,
      actualChangePct: actual,
      outcome:
        c.direction == null || actual == null
          ? "unclear"
          : gradeOutcome(c.direction, actual),
      regime: regimeOf(date),
    };
  });

  const bucketOrder = ["unanimous", "minus-one", "sixty", "split"];
  const groupMap = new Map<
    string,
    {
      voters: number;
      bucket: string;
      label: string;
      days: DayConsensus[];
    }
  >();
  for (const day of gradedDays) {
    const b = consensusBucket(day.votes.length, day.count, day.tied);
    const key = `${day.votes.length}|${b.key}`;
    const group = groupMap.get(key) ?? {
      voters: day.votes.length,
      bucket: b.key,
      label: b.label,
      days: [],
    };
    group.days.push(day);
    groupMap.set(key, group);
  }
  const groups = [...groupMap.values()]
    .sort(
      (a, b) =>
        b.voters - a.voters ||
        bucketOrder.indexOf(a.bucket) - bucketOrder.indexOf(b.bucket),
    )
    .map((g) => {
      const right = g.days.filter((d) => d.outcome === "right").length;
      const wrong = g.days.filter((d) => d.outcome === "wrong").length;
      const unclear = g.days.length - right - wrong;
      const actuals = g.days
        .map((d) => d.actualChangePct)
        .filter((v): v is number => v != null);
      return {
        voters: g.voters,
        bucket: g.bucket,
        label: g.label,
        samples: g.days.length,
        right,
        wrong,
        unclear,
        hitRate:
          g.days.length > 0
            ? Math.round((right / g.days.length) * 1000) / 10
            : null,
        avgChangePct:
          actuals.length > 0
            ? Math.round(
                (actuals.reduce((s, v) => s + v, 0) / actuals.length) * 100,
              ) / 100
            : null,
        avgAbsChangePct:
          actuals.length > 0
            ? Math.round(
                (actuals.reduce((s, v) => s + Math.abs(v), 0) /
                  actuals.length) *
                  100,
              ) / 100
            : null,
        insufficient: g.days.length < 20,
      };
    });

  // Latest lock day (graded or not): final wins over preliminary.
  const allDates = [...new Set(locks.map((r) => r.date))].sort();
  const latestDate = allDates[allDates.length - 1] ?? null;
  let latest: ConsensusOut["latest"] = null;
  if (latestDate) {
    const hasFinal = locks.some(
      (r) => r.date === latestDate && r.kind === "final" && !r.dataQuality,
    );
    const kind = hasFinal ? "final" : "preliminary";
    const entries = votesFor(latestDate, kind);
    const votes = presentVotes(entries);
    const c = consensusOf(votes);
    latest = {
      date: latestDate,
      kind,
      votes: voteOut(entries),
      voterCount: votes.length,
      consensusDirection: c.direction,
      consensusCount: c.count,
      consensusPct: c.pct,
      tied: c.tied,
    };
  }

  // Timeline: graded final days plus the latest ungraded lock day, newest
  // first, capped at 30 entries (only as many as actually exist).
  const timeline: ConsensusOut["timeline"] = gradedDays.map((day) => ({
    date: day.date,
    kind: "final" as const,
    votes: voteOut(votesFor(day.date, "final")),
    voterCount: day.votes.length,
    consensusDirection: day.direction,
    consensusCount: day.count,
    consensusPct: day.pct,
    tied: day.tied,
    actualChangePct: day.actualChangePct,
    outcome: day.outcome,
    regime: day.regime,
  }));
  if (latest && !gradedDates.includes(latest.date)) {
    timeline.push({
      date: latest.date,
      kind: latest.kind,
      votes: latest.votes,
      voterCount: latest.voterCount,
      consensusDirection: latest.consensusDirection,
      consensusCount: latest.consensusCount,
      consensusPct: latest.consensusPct,
      tied: latest.tied,
      actualChangePct: null,
      outcome: null,
      regime: regimeOf(latest.date),
    });
  }
  timeline.sort((a, b) => b.date.localeCompare(a.date));

  const regimeLabels = { bull: "多頭", bear: "空頭", range: "盤整" } as const;
  const regimes = (["bull", "bear", "range"] as const).map((regime) => {
    const days = gradedDays.filter((d) => d.regime === regime);
    return {
      regime,
      label: regimeLabels[regime],
      days: days.length,
      insufficient: days.length < 20,
      methods: CONSENSUS_METHODS.map((m) => {
        const rows = days.flatMap((d) =>
          d.votes.filter((v) => v.method === m.key),
        );
        const right = rows.filter((v) => v.outcome === "right").length;
        const wrong = rows.filter((v) => v.outcome === "wrong").length;
        return {
          method: m.key,
          label: m.label,
          samples: rows.length,
          right,
          wrong,
          unclear: rows.length - right - wrong,
          hitRate:
            rows.length > 0
              ? Math.round((right / rows.length) * 1000) / 10
              : null,
          insufficient: rows.length < 20,
        };
      }),
    };
  });

  const weeklyDates = [...new Set(weeklyRows.map((r) => r.targetWeekEnd))].sort();
  const latestWeek = weeklyDates[weeklyDates.length - 1] ?? null;

  return {
    ok: true,
    message: "八法共識統計完成",
    inventory,
    latest,
    weeklyLatest: latestWeek
      ? {
          targetWeekEnd: latestWeek,
          rows: weeklyRows
            .filter((r) => r.targetWeekEnd === latestWeek)
            .sort((a, b) => a.windowDays - b.windowDays)
            .map((r) => ({
              windowDays: r.windowDays,
              direction: r.direction,
              expectedPct: r.expectedPct,
              outcome: r.outcome,
            })),
        }
      : null,
    stats: {
      totalDays: gradedDays.length,
      intersectionDays: gradedDays.filter(
        (d) => d.votes.length === CONSENSUS_METHODS.length,
      ).length,
      ...dateRange(gradedDates),
      groups,
    },
    timeline: timeline.slice(0, 30),
    regimes,
    regimeUnknownDays: gradedDays.filter((d) => d.regime == null).length,
  };
}

export type HoldingsValueHistoryOut = {
  ok: boolean;
  days: Array<{ date: string; closes: Record<string, number> }>;
};

/** The daily closes behind getHoldingsValueHistory （持股頁總市值
 *  走勢） — extracted so the 問一問 Q&A's holdings-trend answers
 *  price the same recorded closes as the chart, never a second
 *  series. See the action description for the fill rules. */
export async function loadHoldingsValueHistory(
  ctx: Ctx,
  symbols: string[],
): Promise<HoldingsValueHistoryOut> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select({
      symbol: schema.quoteSnapshots.symbol,
      tradeDate: schema.quoteSnapshots.tradeDate,
      latest: schema.quoteSnapshots.latest,
    })
    .from(schema.quoteSnapshots)
    .where(
      and(
        inArray(schema.quoteSnapshots.symbol, symbols),
        isNotNull(schema.quoteSnapshots.latest),
      ),
    )
    .orderBy(asc(schema.quoteSnapshots.id));
  // Rows arrive in insertion order, so the last write per
  // (date, symbol) is that date's final recorded quote.
  const byDate = new Map<string, Map<string, number>>();
  const firstSnapshotDate = new Map<string, string>();
  for (const r of rows) {
    if (r.latest == null) continue;
    let day = byDate.get(r.tradeDate);
    if (!day) {
      day = new Map<string, number>();
      byDate.set(r.tradeDate, day);
    }
    day.set(r.symbol, r.latest);
    const first = firstSnapshotDate.get(r.symbol);
    if (first == null || r.tradeDate < first)
      firstSnapshotDate.set(r.symbol, r.tradeDate);
  }
  // Backfill BEFORE each symbol's snapshot window with its
  // historical daily closes (fetchTwYearBars: TWSE STOCK_DAY
  // official closes for listed names, Yahoo for TPEx),
  // so the chart can start at the earliest date the historical
  // closes reach. Only dates strictly before that symbol's
  // first snapshot date are filled: gaps INSIDE the snapshot
  // window stay missing (no interpolation, no carry-forward),
  // and a symbol whose fetch fails simply keeps its snapshot
  // window only.
  await ensureCorporateActions(ctx);
  await Promise.all(
    symbols.map(async (symbol) => {
      let bars: UsYearBar[] = [];
      try {
        bars = await fetchTwYearBars(symbol);
      } catch {
        bars = [];
      }
      if (bars.length === 0) return;
      // Raw closes are NOT split-adjusted (00662 still
      // trades on its pre-split scale before the 2026-11 split)
      // while the recorded positions are post-split share
      // counts, so pre-split closes are restated by the split
      // ratio from corporate_actions — split-only, because the
      // snapshot segment likewise uses raw traded prices (no
      // cash-dividend subtraction). A Yahoo series switches
      // scale a few sessions BEFORE the recorded effective
      // date, so the restatement boundary is the seam in the
      // fetched series itself: the last session before the
      // effective date whose close sits ~ratio× the next
      // session's (a real Taiwan session can never move 3×, so
      // the seam test cannot misfire). No seam found → fall
      // back to the recorded effective date.
      const splits = (await getCorporateActions(ctx, symbol))
        .filter(
          (a) =>
            a.kind === "split" &&
            a.ratio != null &&
            a.ratio > 0 &&
            a.actionDate <= (bars[bars.length - 1]?.date ?? ""),
        )
        .sort((a, b) => b.actionDate.localeCompare(a.actionDate));
      const closes = bars.map((b) => b.close);
      for (const s of splits) {
        const ratio = s.ratio ?? 1;
        let seam = -1;
        for (let i = 0; i + 1 < bars.length; i++) {
          const cur = bars[i];
          const nxt = bars[i + 1];
          if (!cur || !nxt || cur.date >= s.actionDate) continue;
          const jump = (closes[i] ?? 0) / (closes[i + 1] ?? 1);
          if (jump > ratio * 0.6 && jump < ratio * 1.5) seam = i;
        }
        for (let i = 0; i < bars.length; i++) {
          const bar = bars[i];
          if (!bar) continue;
          const beforeBoundary =
            seam >= 0 ? i <= seam : bar.date < s.actionDate;
          if (beforeBoundary) closes[i] = (closes[i] ?? 0) / ratio;
        }
      }
      const cutoff = firstSnapshotDate.get(symbol);
      for (let i = 0; i < bars.length; i++) {
        const bar = bars[i];
        const close = closes[i];
        if (!bar || close == null) continue;
        if (cutoff != null && bar.date >= cutoff) continue;
        if (!(close > 0)) continue;
        let day = byDate.get(bar.date);
        if (!day) {
          day = new Map<string, number>();
          byDate.set(bar.date, day);
        }
        if (!day.has(symbol)) day.set(symbol, close);
      }
    }),
  );
  const days = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, closes]) => ({
      date,
      closes: Object.fromEntries(closes),
    }));
  return { ok: true, days };
}

// --- 問一問：自然語言問答 (added 2026-12-12) ------------------------------
// Today-page Q&A card. The backend classifies the Chinese question
// deterministically （持股／個股／大盤／股息／共識／行事曆， plus an
// explicit unsupported bucket), gathers facts ONLY through the same
// loaders behind the existing actions （持股總覽口徑 +
// loadHoldingsValueHistory, loadDividendReceipts, loadFocusDetail /
// loadFocusTwseExtras / loadFocusFundamentals, buildTwSignalLights,
// loadConsensus, loadIndexChart, loadCalendar), then asks
// ctx.inference — the same call the AI 日報 generation uses — to
// rewrite those facts in plain Traditional Chinese. The model never
// sees anything but the gathered facts, and its answer is accepted
// only if every number in it already appears in the facts or the
// question (no rounding, no unit conversion, no invented figures);
// otherwise the deterministic fact draft is returned instead. No
// personalised buy/sell advice, no buy points, no individual-stock
// price prediction — only the eight methods' already-locked
// directions are relayed. Data the Space does not hold （券商分點、
// 即時 tick 等） is answered as 查不到， never substituted.

type AskCategory =
  | "holdings"
  | "stock"
  | "market"
  | "dividend"
  | "consensus"
  | "calendar"
  | "unsupported";

const ASK_CATEGORY_LABEL: Record<AskCategory, string> = {
  holdings: "持股",
  stock: "個股",
  market: "大盤",
  dividend: "股息",
  consensus: "八法共識",
  calendar: "行事曆",
  unsupported: "查不到／不提供",
};

// Structured 八法共識 block (2026-12-23): the general consensus answer
// is rendered as conclusion-first summary + per-method list instead of
// a paragraph wall, so the client gets the vote fields directly from
// loadConsensus rather than parsing the answer text. Null for every
// other category (and when no lock exists yet).
const askConsensusBlock = z.object({
  date: z.string(),
  kind: z.enum(["preliminary", "final"]),
  kindLabel: z.string(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  tied: z.boolean(),
  consensusCount: z.number(),
  voterCount: z.number(),
  consensusPct: z.number(),
  votes: z.array(
    z.object({
      label: z.string(),
      direction: z.enum(["up", "down", "flat"]).nullable(),
      probability: z.number().nullable(),
    }),
  ),
  weekly: z
    .object({
      targetWeekEnd: z.string(),
      rows: z.array(
        z.object({
          windowDays: z.number(),
          direction: z.string(),
          expectedPct: z.number(),
        }),
      ),
    })
    .nullable(),
  historyNote: z.string().nullable(),
  gradedNote: z.string().nullable(),
});

export const askQuestionResponse = z.object({
  ok: z.boolean(),
  category: z.enum([
    "holdings",
    "stock",
    "market",
    "dividend",
    "consensus",
    "calendar",
    "unsupported",
  ]),
  categoryLabel: z.string(),
  symbol: z.string().nullable(),
  answer: z.string(),
  // The exact fact lines the answer was built from, shown under
  // 「依據與來源」 so every number can be reconciled with its page.
  facts: z.array(z.string()),
  sources: z.array(
    z.object({ label: z.string(), date: z.string().nullable() }),
  ),
  dataDate: z.string().nullable(),
  // False when the AI rewrite was unavailable or failed the number
  // check and the deterministic fact draft is shown instead. The
  // structured consensus block is deterministic by design, so it
  // also carries aiOk=false without being an AI failure.
  aiOk: z.boolean(),
  consensus: askConsensusBlock.nullable(),
});

export type AskOut = z.infer<typeof askQuestionResponse>;

type AskSource = { label: string; date: string | null };
type AskFacts = {
  facts: string[];
  sources: AskSource[];
  dataDate: string | null;
  draft: string;
  consensus?: z.infer<typeof askConsensusBlock> | null;
};

type AskHistoryItem = { question: string; answer: string };

function askFmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}
function askFmtSigned(n: number): string {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + askFmtInt(Math.abs(n));
}
function askFmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(digits) + "%";
}
function askFmtPrice(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

const ASK_NAME_ALIASES: Record<string, string> = {
  台積電: "2330",
  聯發科: "2454",
  鴻海: "2317",
  廣達: "2382",
  緯創: "3231",
  聯電: "2303",
  長榮: "2603",
  富邦金: "2881",
  中華電: "2412",
  緯穎: "6669",
  奇鋐: "3017",
  台達電: "2308",
  日月光: "3711",
  南亞科: "2408",
  玉山金: "2884",
  台泥: "1101",
  威聯通: "7805",
};

function askSymbolIn(text: string): string | null {
  const codes = text.match(/(?<![0-9A-Za-z])[0-9]{4,6}[A-Z]?(?![0-9A-Za-z])/g) ?? [];
  for (const code of codes) {
    if (NAME_BY_SYMBOL.has(code)) return code;
  }
  const names = [...NAME_BY_SYMBOL.entries()].sort(
    (a, b) => b[1].length - a[1].length,
  );
  for (const [code, name] of names) {
    if (name.length >= 2 && text.includes(name)) return code;
  }
  for (const [alias, code] of Object.entries(ASK_NAME_ALIASES)) {
    if (text.includes(alias)) return code;
  }
  return null;
}

function askUnknownCodeIn(text: string): string | null {
  const codes = text.match(/(?<![0-9A-Za-z])[0-9]{4,6}[A-Z]?(?![0-9A-Za-z])/g) ?? [];
  for (const code of codes) {
    if (NAME_BY_SYMBOL.has(code)) continue;
    // Years （今年 2026) and method numbers are not stock codes.
    if (/^(19|20)[0-9]{2}$/.test(code)) continue;
    return code;
  }
  return null;
}

type AskClassified = {
  category: AskCategory;
  symbol: string | null;
  unknownCode: string | null;
  methodNo: number | null;
  account: string | null;
  unsupportedReason: string | null;
};

const ASK_UNSUPPORTED_TOPICS: Array<{ re: RegExp; label: string }> = [
  { re: /分點|隔日沖|主力進出|券商買賣超/, label: "券商分點／主力進出" },
  { re: /tick|逐筆|即時成交明細/i, label: "即時逐筆 tick" },
  { re: /逐字稿|法說會全文|財報全文/, label: "法說會逐字稿／財報全文" },
  { re: /未平倉|put\s*\/?\s*call|選擇權籌碼/i, label: "期貨／選擇權未平倉籌碼" },
  { re: /內線|未公開資訊/, label: "未公開資訊" },
  { re: /分析師目標價|券商目標價|法人目標價/, label: "分析師／券商目標價" },
];

function classifyAskQuestion(
  question: string,
  history: AskHistoryItem[],
): AskClassified {
  const q = question.trim();
  const symbol = askSymbolIn(q);
  const unknownCode = symbol ? null : askUnknownCodeIn(q);
  const methodMatch = q.match(/方法\s*([1-8])/);
  const methodNo = methodMatch?.[1] ? Number(methodMatch[1]) : null;
  const account = q.includes(ACCOUNT_2_LABEL)
    ? ACCOUNT_2_LABEL
    : q.includes(ACCOUNT_1_LABEL)
      ? ACCOUNT_1_LABEL
      : null;
  const base = { symbol, unknownCode, methodNo, account };

  for (const topic of ASK_UNSUPPORTED_TOPICS) {
    if (topic.re.test(q)) {
      return {
        ...base,
        category: "unsupported",
        unsupportedReason: `這個 Space 沒有${topic.label}的資料，所以查不到，也不會用其他數字代替。可以改問持股損益、股息入帳、八法共識、個股支撐壓力或行事曆除息。`,
      };
    }
  }
  const asksLight = /燈號/.test(q);
  if (
    /該不該|該買|該賣|要不要買|要不要賣|可以買嗎|能買嗎|值得買|買點|賣點|進場點|出場點|加碼|減碼|停損|停利|推薦.{0,6}買|建議.{0,6}(買|賣)|買哪一|賣哪一|梭哈/.test(
      q,
    ) &&
    !(asksLight && !/該|要不要|可以買|值得/.test(q))
  ) {
    return {
      ...base,
      category: "unsupported",
      unsupportedReason:
        "這裡不給個人化買賣建議、買點或賣點。可以改問事實型問題，例如目前未實現損益、燈號狀態、支撐壓力價位，或八法已鎖定的方向與共識。",
    };
  }
  const marketContext = /大盤|加權|八法|共識|方法\s*[1-8]/.test(q);
  if (
    !marketContext &&
    /會漲嗎|會跌嗎|漲到多少|跌到多少|未來.{0,8}(股價|價格)|預測.{0,8}(股價|價格)|明天.{0,8}(漲|跌)/.test(
      q,
    )
  ) {
    return {
      ...base,
      category: "unsupported",
      unsupportedReason:
        "這裡不預測個股未來股價。可以改問目前股價、支撐壓力、燈號，或八法對大盤已鎖定的方向與共識。",
    };
  }
  if (methodNo != null || /共識|八法|命中率/.test(q)) {
    return { ...base, category: "consensus", unsupportedReason: null };
  }
  const calendarExplicit =
    /行事曆|近期大事|法說會|除息日|配息日|發放日|有哪些除息|除息.{0,6}有哪些|這個月.{0,8}除|本月.{0,8}除|下個月.{0,8}除|下次除息|什麼時候除息|即將除息|除息預告/.test(
      q,
    );
  if (calendarExplicit && !/入帳|配了多少|實收/.test(q)) {
    return { ...base, category: "calendar", unsupportedReason: null };
  }
  if (/股息|配息|除息|配了|入帳|分配金額|實收/.test(q)) {
    return { ...base, category: "dividend", unsupportedReason: null };
  }
  if (
    /我的|持股|持有|賺|虧|損益|市值|成本|帳號一|帳號二|帳戶|佔比|比重|集中度|總資產/.test(
      q,
    )
  ) {
    return { ...base, category: "holdings", unsupportedReason: null };
  }
  if (/大盤|加權|櫃買|成交值|漲跌家數|週線|盤勢/.test(q)) {
    return { ...base, category: "market", unsupportedReason: null };
  }
  if (
    symbol ||
    unknownCode ||
    /燈號|支撐|壓力|關鍵價|本益比|股價|營收|法人|融資|均線|基本面/i.test(q)
  ) {
    return { ...base, category: "stock", unsupportedReason: null };
  }
  // Follow-ups （那帳號二呢／它今年配多少） inherit the previous turn.
  const prev = history[history.length - 1];
  if (prev && /那|它|這檔|呢|還|也/.test(q)) {
    const prevClass = classifyAskQuestion(prev.question, []);
    if (prevClass.category !== "unsupported") {
      return {
        category: prevClass.category,
        symbol: symbol ?? prevClass.symbol,
        unknownCode,
        methodNo: methodNo ?? prevClass.methodNo,
        account: account ?? prevClass.account,
        unsupportedReason: null,
      };
    }
  }
  return {
    ...base,
    category: "unsupported",
    unsupportedReason:
      "這個問題不在目前能回答的範圍內。這裡可以查持股損益與市值、個股股價／支撐壓力／燈號／基本面、大盤走勢、股息入帳、八法共識與命中率、行事曆除息與法說會；查不到的資料會明說，不會猜。",
  };
}

type AskHoldingRow = {
  account: string;
  symbol: string;
  name: string;
  shares: number;
  avgCost: number;
  cost: number;
  price: number | null;
  quoteDate: string;
  quoteTime: string;
  mv: number | null;
  pnl: number | null;
  pnlPct: number | null;
};

async function askHoldingsFacts(
  ctx: Ctx,
  question: string,
  symbol: string | null,
  accountFilter: string | null,
): Promise<AskFacts> {
  const db = ctx.db<typeof schema>();
  const [quotes, tradeRows] = await Promise.all([
    latestQuoteBySymbol(ctx),
    db.select().from(schema.realTrades),
  ]);
  // Self-hosted bases are the synced checkpoints (no screenshot
  // record date is stored for a sync), not static tables.
  const accounts = personalAccountBases(ctx);
  const rowsByAccount = new Map<string, AskHoldingRow[]>();
  for (const { account, base } of accounts) {
    const symbols = new Set<string>([
      ...Object.keys(base),
      ...tradeRows
        .filter((t) => brokerAccountLabel(t.account) === account)
        .map((t) => t.symbol),
    ]);
    const rows: AskHoldingRow[] = [];
    for (const sym of symbols) {
      const basePos = base[sym];
      const adj = adjustPosition(
        basePos ?? { shares: 0, avgCost: 0 },
        tradeRows.filter(
          (t) =>
            brokerAccountLabel(t.account) === account &&
            t.symbol === sym &&
            t.id > ctx.personal.checkpointThrough(account, sym),
        ),
      );
      if (adj.shares <= 0) continue;
      const quote = quotes.get(sym);
      const price = quote?.latest ?? null;
      const cost = adj.shares * adj.avgCost;
      const mv = price != null ? adj.shares * price : null;
      const pnl = mv != null ? mv - cost : null;
      rows.push({
        account,
        symbol: sym,
        name:
          NAME_BY_SYMBOL.get(sym) ??
          tradeRows.find((t) => t.symbol === sym && t.name)?.name ??
          sym,
        shares: adj.shares,
        avgCost: adj.avgCost,
        cost,
        price,
        quoteDate: quote?.tradeDate ?? "",
        quoteTime: quote?.tradeTime ?? "",
        mv,
        pnl,
        pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
      });
    }
    rowsByAccount.set(account, rows);
  }
  const allRows = [...rowsByAccount.values()].flat();
  const quoteDates = allRows.map((r) => r.quoteDate).filter(Boolean).sort();
  const dataDate = quoteDates[quoteDates.length - 1] ?? null;
  const sources: AskSource[] = [
    {
      label: "持股總覽口徑（同步持股部位＋手動交易調整）",
      date: dataDate,
    },
    { label: "證交所 MIS 即時行情（最新報價）", date: dataDate },
  ];
  const facts: string[] = [];

  const accountTotals = (account: string) => {
    const rows = rowsByAccount.get(account) ?? [];
    const quoted = rows.filter((r) => r.mv != null);
    // Unified missing-quote semantics (P1): the account total is
    // null （不可得） while any holding is unquoted; the quoted
    // subset's sum is disclosed separately as quotedMV, never
    // presented as the total. All-quoted arithmetic is unchanged.
    const quotedMV =
      quoted.length > 0 ? quoted.reduce((s, r) => s + (r.mv ?? 0), 0) : null;
    const fullCost = rows.reduce((s, r) => s + r.cost, 0);
    const quotedCost = quoted.reduce((s, r) => s + r.cost, 0);
    const allQuoted = quoted.length === rows.length && rows.length > 0;
    const totalMV = allQuoted ? quotedMV : null;
    const costBasis = fullCost;
    const totalPnl = totalMV != null ? totalMV - costBasis : null;
    return {
      rows,
      quoted,
      totalMV,
      quotedMV,
      fullCost,
      quotedCost,
      costBasis,
      totalPnl,
      allQuoted,
    };
  };

  if (symbol) {
    const rows = allRows.filter(
      (r) => r.symbol === symbol && (!accountFilter || r.account === accountFilter),
    );
    const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
    if (rows.length === 0) {
      const quote = quotes.get(symbol);
      facts.push(
        `${symbol} ${name}不在目前的真實持股裡（帳號一與帳號二兩帳戶都沒有這檔的部位），所以沒有未實現損益可查。`,
      );
      if (quote?.latest != null) {
        facts.push(
          `${symbol} 最新價 ${askFmtPrice(quote.latest)} 元（${quote.tradeDate} ${quote.tradeTime}，漲跌幅 ${askFmtPct(quote.changePct)}）。`,
        );
      }
      return { facts, sources, dataDate, draft: facts.join("\n") };
    }
    for (const r of rows) {
      facts.push(
        r.price != null && r.mv != null && r.pnl != null
          ? `${r.account}持有 ${r.symbol} ${r.name} ${askFmtInt(r.shares)} 股，平均成本 ${askFmtPrice(r.avgCost)} 元，成本合計 NT$${askFmtInt(r.cost)}；最新價 ${askFmtPrice(r.price)} 元（${r.quoteDate} ${r.quoteTime}），市值 NT$${askFmtInt(r.mv)}，未實現損益 NT$${askFmtSigned(r.pnl)}（${askFmtPct(r.pnlPct)}）。`
          : `${r.account}持有 ${r.symbol} ${r.name} ${askFmtInt(r.shares)} 股，平均成本 ${askFmtPrice(r.avgCost)} 元，成本合計 NT$${askFmtInt(r.cost)}；目前查不到最新報價，市值與未實現損益待更新，不估算。`,
      );
    }
    if (rows.length > 1 && rows.every((r) => r.mv != null && r.pnl != null)) {
      const mv = rows.reduce((s, r) => s + (r.mv ?? 0), 0);
      const pnl = rows.reduce((s, r) => s + (r.pnl ?? 0), 0);
      const cost = rows.reduce((s, r) => s + r.cost, 0);
      facts.push(
        `兩帳戶合計（持股總覽仍分開列示，這裡只是相加對照）：${symbol} 市值 NT$${askFmtInt(mv)}，未實現損益 NT$${askFmtSigned(pnl)}（${askFmtPct(cost > 0 ? (pnl / cost) * 100 : null)}）。`,
      );
    }
    return { facts, sources, dataDate, draft: facts.join("\n") };
  }

  const totals = accounts
    .filter(({ account }) => !accountFilter || account === accountFilter)
    .map(({ account }) => ({ account, ...accountTotals(account) }));
  for (const t of totals) {
    facts.push(
      t.totalMV != null && t.totalPnl != null
        ? `${t.account}共 ${t.rows.length} 檔，總市值 NT$${askFmtInt(t.totalMV)}，總成本 NT$${askFmtInt(t.costBasis)}，未實現損益 NT$${askFmtSigned(t.totalPnl)}（${askFmtPct(t.costBasis > 0 ? (t.totalPnl / t.costBasis) * 100 : null)}）。`
        : `${t.account}共 ${t.rows.length} 檔，只有 ${t.quoted.length}/${t.rows.length} 檔取得報價，總市值與未實現損益不可得，不以成本代替${t.quotedMV != null ? `（已報價部分市值 NT$${askFmtInt(t.quotedMV)}，僅供對照、不是總市值）` : ""}。`,
    );
  }
  if (totals.length > 1 && totals.every((t) => t.totalMV != null)) {
    const mv = totals.reduce((s, t) => s + (t.totalMV ?? 0), 0);
    const pnl = totals.reduce((s, t) => s + (t.totalPnl ?? 0), 0);
    facts.push(
      `兩帳戶相加總市值 NT$${askFmtInt(mv)}，未實現損益合計 NT$${askFmtSigned(pnl)}（持股總覽兩帳戶分開列示）。`,
    );
  }
  const bySymbol = new Map<string, { mv: number; pnl: number; name: string }>();
  for (const r of allRows) {
    if (r.mv == null || r.pnl == null) continue;
    if (accountFilter && r.account !== accountFilter) continue;
    const entry = bySymbol.get(r.symbol) ?? { mv: 0, pnl: 0, name: r.name };
    entry.mv += r.mv;
    entry.pnl += r.pnl;
    bySymbol.set(r.symbol, entry);
  }
  const combined = [...bySymbol.entries()].map(([sym, v]) => ({ sym, ...v }));
  const totalMvAll = combined.reduce((s, r) => s + r.mv, 0);
  const biggest = combined.slice().sort((a, b) => b.mv - a.mv)[0];
  if (biggest && totalMvAll > 0) {
    facts.push(
      `市值最大的一檔是 ${biggest.sym} ${biggest.name}，市值 NT$${askFmtInt(biggest.mv)}，佔 ${((biggest.mv / totalMvAll) * 100).toFixed(1)}%。`,
    );
  }
  const best = combined.slice().sort((a, b) => b.pnl - a.pnl)[0];
  const worst = combined.slice().sort((a, b) => a.pnl - b.pnl)[0];
  if (best && worst && best.sym !== worst.sym) {
    facts.push(
      `未實現損益最高的是 ${best.sym} ${best.name} NT$${askFmtSigned(best.pnl)}，最低的是 ${worst.sym} ${worst.name} NT$${askFmtSigned(worst.pnl)}（同代號兩帳戶相加）。`,
    );
  }

  if (/走勢|歷史|變化|最近|這個月|本月/.test(question)) {
    try {
      const symbols = [
        ...new Set(allRows.map((r) => r.symbol)),
      ];
      const history = await loadHoldingsValueHistory(ctx, symbols);
      const positionsOn = (
        account: string,
        base: Record<string, { shares: number; avgCost: number }>,
        date: string,
      ) => {
        const map = new Map<string, { shares: number; cost: number }>();
        const syms = new Set<string>([
          ...Object.keys(base),
          ...tradeRows.filter((t) => t.account === account).map((t) => t.symbol),
        ]);
        for (const sym of syms) {
          const basePos = base[sym];
          const adj = adjustPosition(
            basePos ?? { shares: 0, avgCost: 0 },
            tradeRows.filter(
              (t) =>
                brokerAccountLabel(t.account) === account &&
                t.symbol === sym &&
                t.date <= date &&
                t.id > ctx.personal.checkpointThrough(account, sym),
            ),
          );
          if (adj.shares > 0) {
            map.set(sym, { shares: adj.shares, cost: adj.shares * adj.avgCost });
          }
        }
        return map;
      };
      const points: Array<{ date: string; total: number; cost: number }> = [];
      for (const day of history.days) {
        let total = 0;
        let cost = 0;
        let complete = true;
        for (const { account, base } of accounts) {
          if (accountFilter && account !== accountFilter) continue;
          for (const [sym, pos] of positionsOn(account, base, day.date)) {
            const close = day.closes[sym];
            if (close == null) {
              complete = false;
              break;
            }
            total += pos.shares * close;
            cost += pos.cost;
          }
          if (!complete) break;
        }
        if (complete && total > 0) points.push({ date: day.date, total, cost });
      }
      const latest = points[points.length - 1];
      const prior = points[Math.max(0, points.length - 21)];
      if (latest && prior && latest.date !== prior.date) {
        facts.push(
          `總市值走勢（與持股頁同一份每日收盤紀錄）：${prior.date} 為 NT$${askFmtInt(prior.total)}，最新完整紀錄日 ${latest.date} 為 NT$${askFmtInt(latest.total)}，變化 NT$${askFmtSigned(latest.total - prior.total)}（${askFmtPct(((latest.total - prior.total) / prior.total) * 100)}）；${latest.date} 未實現損益 NT$${askFmtSigned(latest.total - latest.cost)}。`,
        );
        sources.push({
          label: "持股頁總市值走勢（getHoldingsValueHistory 每日收盤）",
          date: latest.date,
        });
      }
    } catch {
      facts.push("總市值走勢資料暫時無法取得，這次只回答目前市值與損益，不估算歷史變化。");
    }
  }
  return { facts, sources, dataDate, draft: facts.join("\n") };
}

async function askDividendFacts(
  ctx: Ctx,
  question: string,
  symbol: string | null,
  accountFilter: string | null,
): Promise<AskFacts> {
  const today = taipeiNowParts().today;
  const currentYear = Number(today.slice(0, 4));
  const yearMatch = question.match(/(20[0-9]{2})\s*年/);
  const year = yearMatch?.[1]
    ? Number(yearMatch[1])
    : /今年|本年/.test(question)
      ? currentYear
      : /去年/.test(question)
        ? currentYear - 1
        : null;
  const data = await loadDividendReceipts(ctx);
  const scoped = data.records.filter(
    (r) =>
      (!symbol || r.symbol === symbol) &&
      (!accountFilter || r.account === accountFilter) &&
      (year == null || r.payDate.startsWith(`${year}-`)),
  );
  const paid = scoped.filter((r) => r.payDate <= today);
  const pending = scoped.filter((r) => r.payDate > today);
  const paidNet = paid.reduce((s, r) => s + r.netAmount, 0);
  const paidGross = paid.reduce((s, r) => s + r.grossAmount, 0);
  const pendingNet = pending.reduce((s, r) => s + r.netAmount, 0);
  const scopeLabel = `${symbol ? `${symbol} ${NAME_BY_SYMBOL.get(symbol) ?? ""} ` : ""}${year != null ? `${year} 年` : "全部年度"}${accountFilter ? `（${accountFilter}）` : ""}`;
  const facts: string[] = [];
  const sources: AskSource[] = [
    {
      label: "股息入帳紀錄（收益分配通知書逐筆記錄，兩帳戶合計）",
      date: today,
    },
  ];
  if (scoped.length === 0) {
    facts.push(
      `股息入帳紀錄裡查不到${scopeLabel}的入帳紀錄（已入帳 0 筆、實收 NT$0）。這只代表本站沒有這筆通知書紀錄，不代表這檔沒有配息；沒有紀錄就不估算金額。`,
    );
    const allForSymbol = symbol
      ? data.records.filter((r) => r.symbol === symbol)
      : data.records;
    if (allForSymbol.length > 0) {
      const latest = allForSymbol[0];
      if (latest) {
        facts.push(
          `本站現有${symbol ? ` ${symbol}` : ""}入帳紀錄共 ${allForSymbol.length} 筆，最新一筆發放日 ${latest.payDate}、實收 NT$${askFmtInt(latest.netAmount)}。`,
        );
      }
    }
  } else {
    facts.push(
      `${scopeLabel}已入帳 ${paid.length} 筆，實收合計 NT$${askFmtInt(paidNet)}，分配金額合計 NT$${askFmtInt(paidGross)}（發放日在 ${today} 以前、兩帳戶合併計算）。`,
    );
    if (pending.length > 0) {
      facts.push(
        `另有待入帳 ${pending.length} 筆，實付合計 NT$${askFmtInt(pendingNet)}，發放日還沒到，不計入已入帳合計。`,
      );
    }
    for (const r of scoped.slice(0, 8)) {
      facts.push(
        `${r.symbol} ${r.name}${r.account ? `（${r.account}）` : ""}：除息日 ${r.exDate}、發放日 ${r.payDate}${r.payDate > today ? "（待入帳）" : ""}，每單位 ${askFmtPrice(r.perUnit)} 元 × ${askFmtInt(r.units)} 單位，分配 NT$${askFmtInt(r.grossAmount)}，實收 NT$${askFmtInt(r.netAmount)}。`,
      );
    }
    if (scoped.length > 8) {
      facts.push(`其餘 ${scoped.length - 8} 筆明細在持股頁股息入帳紀錄清單。`);
    }
  }
  if (symbol) {
    try {
      await ensureKnownCalendarEvents(ctx);
      const calendar = await loadCalendar(ctx);
      const upcoming = calendar.events
        .filter(
          (e) =>
            e.symbol === symbol &&
            e.kind === "exdiv" &&
            e.date >= today &&
            !e.title.includes("發放"),
        )
        .slice(0, 3);
      for (const e of upcoming) {
        facts.push(
          `行事曆預告（不是入帳紀錄）：${e.date} ${e.title}，${e.detail}`,
        );
      }
      if (upcoming.length > 0) {
        sources.push({
          label: "行事曆除權息預告（證交所／櫃買中心預告表）",
          date: upcoming[0]?.date ?? null,
        });
      }
    } catch {
      // Calendar forecast is a supplement; receipts stand alone.
    }
  }
  return { facts, sources, dataDate: today, draft: facts.join("\n") };
}

async function askConsensusFacts(
  ctx: Ctx,
  question: string,
  methodNo: number | null,
): Promise<AskFacts> {
  const db = ctx.db<typeof schema>();
  const sources: AskSource[] = [
    { label: "成績頁八法共識（已鎖定紀錄彙總）", date: null },
  ];
  const facts: string[] = [];

  if (methodNo != null) {
    const methodLabels: Record<number, string> = {
      1: "方法1・大盤預測模型",
      2: "方法2・口訣預測",
      3: "方法3・技術指標投票",
      4: "方法4・ARIMAX 統計基準",
      5: "方法5・LSTM 深度學習",
      6: "方法6・週期望值預測",
      7: "方法7・HHT 週期預測",
      8: "方法8・布林帶均值回歸",
    };
    const label = methodLabels[methodNo] ?? `方法${methodNo}`;
    if (methodNo === 2) {
      const stats = await loadMantraStats(ctx);
      const appear = stats.reduce((s, m) => s + m.appear, 0);
      const right = stats.reduce((s, m) => s + m.right, 0);
      const wrong = stats.reduce((s, m) => s + m.wrong, 0);
      const unclear = stats.reduce((s, m) => s + m.unclear, 0);
      facts.push(
        `${label}是盤中情境判斷、沒有單一盤前鎖定方向，不納入八法日共識投票。口訣統計目前共出現 ${appear} 次：方向對 ${right} 次、方向錯 ${wrong} 次、未明確判定 ${unclear} 次；二元命中率（對÷（對＋錯），未判定不列入分母）為 ${right + wrong > 0 ? `${((right / (right + wrong)) * 100).toFixed(1)}%` : "—"}。`,
      );
      sources[0] = { label: "成績頁口訣統計（mantra_stats）", date: null };
      return { facts, sources, dataDate: null, draft: facts.join("\n") };
    }
    if (methodNo === 6) {
      const rows = await db
        .select()
        .from(schema.weeklyPredictions)
        .orderBy(asc(schema.weeklyPredictions.targetWeekEnd));
      const graded = rows.filter((r) => r.outcome != null);
      for (const windowDays of [60, 120]) {
        const inWindow = graded.filter((r) => r.windowDays === windowDays);
        const right = inWindow.filter((r) => r.outcome === "right").length;
        facts.push(
          inWindow.length > 0
            ? `${label}近 ${windowDays} 個交易日窗口：已驗收 ${inWindow.length} 週，方向對 ${right} 週，三向命中率 ${((right / inWindow.length) * 100).toFixed(1)}%${inWindow.length < 20 ? "（樣本不足 20，僅供參考）" : ""}。`
            : `${label}近 ${windowDays} 個交易日窗口尚無已驗收紀錄，命中率查不到，不估算。`,
        );
      }
      const latestWeek = rows[rows.length - 1]?.targetWeekEnd;
      if (latestWeek) {
        const latestRows = rows.filter((r) => r.targetWeekEnd === latestWeek);
        facts.push(
          `最新鎖定目標週至 ${latestWeek}：${latestRows.map((r) => `近 ${r.windowDays} 日窗口${dirText(r.direction)}（期望週漲幅 ${askFmtPct(r.expectedPct)}）`).join("；")}。週頻方法不併入日共識。`,
        );
      }
      return {
        facts,
        sources,
        dataDate: latestWeek ?? null,
        draft: facts.join("\n"),
      };
    }
    type LockLite = {
      date: string;
      kind: "preliminary" | "final";
      direction: string;
      probability: number | null;
      outcome: "right" | "wrong" | "unclear" | null;
      actualChangePct: number | null;
    };
    let locks: LockLite[] = [];
    if (methodNo === 1) {
      const rows = await db.select().from(schema.marketPredictions);
      locks = rows.map((r) => ({
        date: r.date,
        kind: r.kind,
        direction: r.direction,
        probability: r.probability,
        outcome: r.outcome,
        actualChangePct: r.actualChangePct,
      }));
    } else {
      const key = (
        { 3: "tech", 4: "arima", 5: "lstm", 7: "hht", 8: "bbands" } as const
      )[methodNo as 3 | 4 | 5 | 7 | 8];
      const rows = await db
        .select()
        .from(schema.methodPredictions)
        .where(eq(schema.methodPredictions.method, key));
      locks = rows
        .filter((r) => !r.dataQuality)
        .map((r) => ({
          date: r.date,
          kind: r.kind,
          direction: r.direction,
          probability: r.probability,
          outcome: r.outcome,
          actualChangePct: r.actualChangePct,
        }));
    }
    const gradedFinal = locks
      .filter((r) => r.kind === "final" && r.outcome != null)
      .sort((a, b) => a.date.localeCompare(b.date));
    const tally = (rows: LockLite[]) => ({
      n: rows.length,
      right: rows.filter((r) => r.outcome === "right").length,
      wrong: rows.filter((r) => r.outcome === "wrong").length,
      unclear: rows.filter((r) => r.outcome === "unclear").length,
    });
    const all = tally(gradedFinal);
    if (all.n === 0) {
      facts.push(`${label}尚無已驗收的定案鎖定紀錄，命中率查不到，不估算。`);
    } else {
      const first = gradedFinal[0];
      const last = gradedFinal[gradedFinal.length - 1];
      facts.push(
        `${label}定案鎖定已驗收 ${all.n} 日（${first?.date} 至 ${last?.date}）：方向對 ${all.right} 日、方向錯 ${all.wrong} 日、未明確判定 ${all.unclear} 日，三向命中率（對÷全部）${((all.right / all.n) * 100).toFixed(1)}%${all.n < 20 ? "（樣本不足 20，僅供參考）" : ""}。`,
      );
      const recent = tally(gradedFinal.slice(-10));
      if (recent.n > 0 && recent.n < all.n) {
        facts.push(
          `最近 ${recent.n} 個已驗收定案日：方向對 ${recent.right} 日，三向命中率 ${((recent.right / recent.n) * 100).toFixed(1)}%。`,
        );
      }
    }
    const latestLock = locks
      .slice()
      .sort((a, b) =>
        a.date !== b.date
          ? b.date.localeCompare(a.date)
          : a.kind === b.kind
            ? 0
            : a.kind === "final"
              ? -1
              : 1,
      )[0];
    if (latestLock) {
      facts.push(
        `最新鎖定：目標日 ${latestLock.date}（${latestLock.kind === "final" ? "定案 07:30" : "初估 21:30"}）${dirText(latestLock.direction)}${latestLock.probability != null ? `，上漲機率 ${latestLock.probability.toFixed(1)}%` : ""}。這是已鎖定的方向轉述，不是買賣建議。`,
      );
    }
    sources[0] = {
      label: "成績頁鎖定紀錄（定案計分，資料品質異常列不計）",
      date: latestLock?.date ?? null,
    };
    return {
      facts,
      sources,
      dataDate: latestLock?.date ?? null,
      draft: facts.join("\n"),
    };
  }

  const consensus = await loadConsensus(ctx);
  const latest = consensus.latest;
  if (!latest) {
    facts.push("八法共識目前查不到鎖定紀錄，無法回答，不估算。");
    return { facts, sources, dataDate: null, draft: facts.join("\n") };
  }
  const kindLabel = latest.kind === "final" ? "定案（07:30 鎖定）" : "初估（21:30 鎖定）";
  facts.push(
    `最新八法共識是目標日 ${latest.date} 的${kindLabel}版本（不是盤中即時判斷）：${latest.voterCount} 種日頻方法投票，${latest.tied || latest.consensusDirection == null ? "票數並列、沒有共識方向" : `共識${dirText(latest.consensusDirection)}，${latest.consensusCount}/${latest.voterCount} 票，共識度 ${latest.consensusPct.toFixed(1)}%`}。`,
  );
  facts.push(
    `各法方向：${latest.votes.map((v) => `${v.label}${v.direction ? dirText(v.direction) : "未鎖定"}${v.probability != null ? `（上漲機率 ${v.probability.toFixed(1)}%）` : ""}`).join("；")}。`,
  );
  facts.push(
    "方法2・口訣是盤中情境文字、沒有單一盤前鎖定方向，不納入日共識投票；方法6・週期望值是週頻，另列不併入。",
  );
  if (consensus.weeklyLatest) {
    facts.push(
      `方法6 本週預測（目標週至 ${consensus.weeklyLatest.targetWeekEnd}）：${consensus.weeklyLatest.rows.map((r) => `近 ${r.windowDays} 日窗口${dirText(r.direction)}（期望週漲幅 ${askFmtPct(r.expectedPct)}）`).join("；")}。`,
    );
  }
  const historyNote = `共識歷史統計：已驗證定案日共 ${consensus.stats.totalDays} 日（${consensus.stats.firstDate ?? "—"} 至 ${consensus.stats.lastDate ?? "—"}），六法齊全交集 ${consensus.stats.intersectionDays} 日；各組樣本多半不足 20，命中率僅供參考，明細在成績頁八法共識區。`;
  facts.push(historyNote);
  let gradedNote: string | null = null;
  if (/昨天|驗證|驗收|對了|準不準/.test(question)) {
    const graded = consensus.timeline.find((t) => t.outcome != null);
    if (graded) {
      gradedNote = `最近已驗證日 ${graded.date}：共識${graded.consensusDirection ? dirText(graded.consensusDirection) : "並列"}（${graded.consensusCount}/${graded.voterCount} 票），實際漲跌 ${askFmtPct(graded.actualChangePct)}，結果${graded.outcome === "right" ? "方向對" : graded.outcome === "wrong" ? "方向錯" : "落在持平帶、未明確判定"}。`;
      facts.push(gradedNote);
    }
  }
  sources[0] = {
    label: "成績頁八法共識（方法1/3/4/5/7/8 定案鎖定投票）",
    date: latest.date,
  };
  return {
    facts,
    sources,
    dataDate: latest.date,
    draft: facts.join("\n"),
    consensus: {
      date: latest.date,
      kind: latest.kind,
      kindLabel,
      direction: latest.consensusDirection,
      tied: latest.tied,
      consensusCount: latest.consensusCount,
      voterCount: latest.voterCount,
      consensusPct: latest.consensusPct,
      votes: latest.votes.map((v) => ({
        label: v.label,
        direction: v.direction,
        probability: v.probability,
      })),
      weekly: consensus.weeklyLatest
        ? {
            targetWeekEnd: consensus.weeklyLatest.targetWeekEnd,
            rows: consensus.weeklyLatest.rows.map((r) => ({
              windowDays: r.windowDays,
              direction: r.direction,
              expectedPct: r.expectedPct,
            })),
          }
        : null,
      historyNote,
      gradedNote,
    },
  };
}

async function askMarketFacts(ctx: Ctx): Promise<AskFacts> {
  const [chart, quotes, market] = await Promise.all([
    loadIndexChart(ctx).catch(() => null),
    latestQuoteBySymbol(ctx),
    loadMarket(ctx),
  ]);
  const facts: string[] = [];
  const sources: AskSource[] = [];
  const bars = chart?.bars ?? [];
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2];
  if (last) {
    facts.push(
      `加權指數 ${last.date} 收盤 ${askFmtPrice(last.close)} 點，漲跌幅 ${askFmtPct(last.changePct)}${prev ? `（前一交易日 ${prev.date} 收盤 ${askFmtPrice(prev.close)} 點）` : ""}${last.volumeYi != null ? `，上市成交金額 ${last.volumeYi.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 億元` : ""}。`,
    );
    if (last.ma20 != null || last.ma60 != null) {
      facts.push(
        `均線位置：MA20 ${last.ma20 != null ? askFmtPrice(last.ma20) : "—"} 點、MA60 ${last.ma60 != null ? askFmtPrice(last.ma60) : "—"} 點${last.ma20 != null ? `，收盤在 MA20 ${last.close >= last.ma20 ? "之上" : "之下"} ${askFmtPct(((last.close - last.ma20) / last.ma20) * 100)}` : ""}。`,
      );
    }
    const back5 = bars[bars.length - 6];
    const back20 = bars[bars.length - 21];
    if (back5 || back20) {
      facts.push(
        `區間變化：${back5 ? `近 5 個交易日 ${askFmtPct(((last.close - back5.close) / back5.close) * 100)}（自 ${back5.date}）` : ""}${back5 && back20 ? "；" : ""}${back20 ? `近 20 個交易日 ${askFmtPct(((last.close - back20.close) / back20.close) * 100)}（自 ${back20.date}）` : ""}。`,
      );
    }
    sources.push({
      label: "大盤走勢（證交所 FMTQIK 收盤與成交金額、MI_5MINS_HIST）",
      date: last.date,
    });
  }
  const t00 = quotes.get("t00");
  if (t00?.latest != null && (!last || t00.tradeDate > last.date)) {
    facts.push(
      `證交所 MIS 最新加權指數 ${askFmtPrice(t00.latest)} 點（${t00.tradeDate} ${t00.tradeTime}，漲跌幅 ${askFmtPct(t00.changePct)}）。`,
    );
    sources.push({ label: "證交所 MIS 即時行情", date: t00.tradeDate });
  }
  const o00 = quotes.get("o00");
  if (o00?.latest != null) {
    facts.push(
      `櫃買指數 ${askFmtPrice(o00.latest)} 點（${o00.tradeDate} ${o00.tradeTime}，漲跌幅 ${askFmtPct(o00.changePct)}）。`,
    );
  }
  if (market?.breadth.listedUp != null) {
    facts.push(
      `上市漲跌家數（${market.tradeDate} 收盤統計）：上漲 ${market.breadth.listedUp} 家、下跌 ${market.breadth.listedDown ?? "—"} 家、平盤 ${market.breadth.listedFlat ?? "—"} 家。`,
    );
    sources.push({ label: "證交所收盤統計（全市場快照）", date: market.tradeDate });
  }
  if (facts.length === 0) {
    facts.push("大盤資料暫時查不到（指數歷史與即時行情都未取得），不估算數字，稍後再問一次。");
  }
  return {
    facts,
    sources,
    dataDate: last?.date ?? t00?.tradeDate ?? null,
    draft: facts.join("\n"),
  };
}

async function askCalendarFacts(
  ctx: Ctx,
  question: string,
  symbol: string | null,
): Promise<AskFacts> {
  const today = taipeiNowParts().today;
  await ensureKnownCalendarEvents(ctx);
  const calendar = await loadCalendar(ctx);
  const currentMonth = today.slice(0, 7);
  const nextMonthDate = new Date(`${currentMonth}-01T00:00:00Z`);
  nextMonthDate.setUTCMonth(nextMonthDate.getUTCMonth() + 1);
  const nextMonth = nextMonthDate.toISOString().slice(0, 7);
  const explicitMonth = question.match(/(?:^|[^0-9])(1[0-2]|[1-9])\s*月/);
  const month = /下個月/.test(question)
    ? nextMonth
    : /這個月|本月/.test(question)
      ? currentMonth
      : explicitMonth?.[1]
        ? `${Number(today.slice(0, 4)) + (/明年/.test(question) ? 1 : 0)}-${explicitMonth[1].padStart(2, "0")}`
        : null;
  const wantExdiv = /除息|除權|配息/.test(question);
  const wantConference = /法說會/.test(question);
  const wantPay = /發放/.test(question);
  // A bare 「這個月有哪些除息」 on a personal dashboard means the
  // user's holdings; the whole-market table (100+ rows a month) is
  // only listed when the question explicitly asks for 全市場／全部.
  const heldOnly =
    wantExdiv && !symbol && !/全市場|全部|所有/.test(question);
  const heldCodes = new Set([
    ...activeCodes(ctx),
    ...Object.keys(REAL_HOLDINGS),
    ...Object.keys(REAL_HOLDINGS_2),
  ]);
  let events = calendar.events.filter((e) => {
    if (symbol && e.symbol !== symbol) return false;
    if (heldOnly && !(e.symbol && heldCodes.has(e.symbol))) return false;
    if (wantExdiv && e.kind !== "exdiv") return false;
    if (wantExdiv && !wantPay && e.title.includes("發放")) return false;
    if (wantConference && e.kind !== "conference") return false;
    if (month) return e.date.startsWith(month);
    return e.date >= today;
  });
  const total = events.length;
  events = events.slice(0, 15);
  const facts: string[] = [];
  const scope = `${month ? `${month} ` : "即將到來"}${heldOnly ? "持股" : ""}${symbol ? `${symbol} ` : ""}${wantExdiv ? "除權息" : wantConference ? "法說會" : "行事曆事件"}`;
  if (total === 0) {
    facts.push(
      `行事曆裡查不到${scope}（目前行事曆涵蓋到 ${calendar.events[calendar.events.length - 1]?.date ?? "—"}）。查不到就不猜日期或金額。`,
    );
  } else {
    facts.push(`${scope}共 ${total} 筆${total > events.length ? `，先列最近 ${events.length} 筆` : ""}：`);
    if (heldOnly) {
      facts.push("這裡只列持股的除權息；要看全市場請問「這個月全市場有哪些除息」。");
    }
    for (const e of events) {
      const detail = e.detail.length > 140 ? `${e.detail.slice(0, 140)}…` : e.detail;
      facts.push(
        `${e.date}${e.endDate && e.endDate !== e.date ? ` 至 ${e.endDate}` : ""}${e.timeLabel ? ` ${e.timeLabel}` : ""}：${e.title}${detail ? `。${detail}` : ""}（來源：${e.source}）`,
      );
    }
  }
  return {
    facts,
    sources: [
      {
        label: "行事曆（證交所／櫃買中心除權息預告、公開資訊觀測站法說會等）",
        date: calendar.fetchedAt ? calendar.fetchedAt.slice(0, 10) : today,
      },
    ],
    dataDate: today,
    draft: facts.join("\n"),
  };
}

async function askStockFacts(
  ctx: Ctx,
  question: string,
  symbol: string | null,
  unknownCode: string | null,
): Promise<AskFacts> {
  if (!symbol) {
    const facts = [
      unknownCode
        ? `${unknownCode} 不在這個 Space 的觀察名單裡，觀察名單深入區沒有這檔的股價、支撐壓力或基本面資料，所以查不到，不會用其他股票的數字代替。觀察名單內的代號可以直接問。`
        : "請提供股票代號或名稱（觀察名單內的標的），例如「2330 支撐壓力在哪」。",
    ];
    return { facts, sources: [], dataDate: null, draft: facts.join("\n") };
  }
  const name = NAME_BY_SYMBOL.get(symbol) ?? symbol;
  const facts: string[] = [];
  const sources: AskSource[] = [];
  let dataDate: string | null = null;

  const wantLight = /燈號/.test(question);
  const wantExtras =
    /本益比|殖利率|股價淨值|融資|融券|券資比|月營收|營收/i.test(question) ||
    /\bPE\b|\bPB\b/.test(question);
  const wantFundamentals = /EPS|毛利率|財報|基本面|獲利/i.test(question);
  const wantDetail =
    /支撐|壓力|關鍵價|指標|KD|RSI|MACD|均線|法人|外資|投信|公告|目標價|怎麼樣|分析|走勢|布林/i.test(
      question,
    ) ||
    (!wantLight && !wantExtras && !wantFundamentals);

  if (wantDetail) {
    const detail = await loadFocusDetail(ctx, symbol).catch(() => null);
    if (detail?.ok) {
      const q = detail.quote;
      if (q?.latest != null) {
        facts.push(
          `${symbol} ${name}最新價 ${askFmtPrice(q.latest)} 元（${q.tradeDate} ${q.tradeTime}，漲跌 ${q.change != null ? askFmtSigned(q.change) : "—"} 元、${askFmtPct(q.changePct)}，昨收 ${q.prevClose != null ? askFmtPrice(q.prevClose) : "—"} 元）。`,
        );
        dataDate = q.tradeDate;
        sources.push({ label: "證交所 MIS 即時行情（觀察名單深入區）", date: q.tradeDate });
      }
      const sr = detail.supportResistance;
      if (sr) {
        facts.push(
          `支撐壓力（觀察名單深入區關鍵價，基準 ${sr.basisDate}，參考價 ${askFmtPrice(sr.reference)} 元・${sr.referenceLabel}）：最近支撐 ${sr.support ? `${askFmtPrice(sr.support.price)} 元（距離 ${askFmtPct(sr.support.distancePct)}，群聚 ${sr.support.touches} 次，最近 ${sr.support.lastDate}）` : "查不到"}；最近壓力 ${sr.resistance ? `${askFmtPrice(sr.resistance.price)} 元（距離 ${askFmtPct(sr.resistance.distancePct)}，群聚 ${sr.resistance.touches} 次，最近 ${sr.resistance.lastDate}）` : "查不到"}。`,
        );
        sources.push({
          label: "觀察名單深入區支撐壓力（近 120 日波段群聚）",
          date: sr.basisDate,
        });
        dataDate = dataDate ?? sr.basisDate;
      } else if (/支撐|壓力|關鍵價/.test(question)) {
        facts.push(`${symbol} 支撐壓力目前查不到（歷史資料不足以群聚），不估算價位。`);
      }
      if (detail.indicators && /指標|KD|RSI|MACD|均線|布林|怎麼樣|分析/.test(question)) {
        const ind = detail.indicators;
        facts.push(
          `技術指標（${ind.asOf}）：MA5 ${askFmtPrice(ind.ma5)}、MA20 ${askFmtPrice(ind.ma20)}、MA60 ${ind.ma60 != null ? askFmtPrice(ind.ma60) : "—"}，KD 的 K ${ind.k.toFixed(1)}／D ${ind.d.toFixed(1)}，RSI ${ind.rsi.toFixed(1)}，MACD DIF ${ind.dif.toFixed(2)}／DEA ${ind.dea.toFixed(2)}，布林帶上軌 ${askFmtPrice(ind.bbUpper)}／下軌 ${askFmtPrice(ind.bbLower)}。`,
        );
        sources.push({ label: "觀察名單深入區技術指標", date: ind.asOf });
      }
      if (detail.inst && /法人|外資|投信/.test(question)) {
        facts.push(
          `法人買賣超（外資＋投信，近 ${detail.inst.daysUsed} 個交易日）：合計 ${askFmtSigned(detail.inst.totalNetLots)} 張，連買 ${detail.inst.streakBuy} 日、連賣 ${detail.inst.streakSell} 日。`,
        );
        sources.push({ label: "證交所 T86／櫃買中心三大法人（觀察名單深入區）", date: dataDate });
      }
      if (/目標價/.test(question)) {
        facts.push(
          detail.targetPrice != null
            ? `你在觀察名單深入區為 ${symbol} 設定的目標價是 ${askFmtPrice(detail.targetPrice)} 元（這是你自己設定的價格，不是分析師目標價）。`
            : `你還沒有在觀察名單深入區為 ${symbol} 設定目標價；這裡也沒有分析師目標價資料。`,
        );
      }
      if (/公告/.test(question)) {
        if (detail.news.length > 0) {
          for (const n of detail.news.slice(0, 3)) {
            facts.push(`重大訊息 ${n.date}：${n.subject}`);
          }
          sources.push({ label: "公開資訊觀測站重大訊息", date: detail.news[0]?.date ?? null });
        } else {
          facts.push(`${symbol} 最近一期重大訊息清單裡查不到公告。`);
        }
      }
    } else {
      facts.push(`${symbol} ${name}觀察名單深入區資料暫時無法取得，不估算股價或支撐壓力，稍後再問一次。`);
    }
  }

  if (wantLight) {
    const lights = await buildTwSignalLights(ctx).catch(() => null);
    const stock = lights?.stocks.find((s) => s.symbol === symbol);
    const lightLabel: Record<string, string> = {
      buy: "買進",
      watch: "觀望",
      avoid: "避開",
      bottom_watch: "抄底觀察",
      insufficient: "資料不足",
    };
    if (stock && stock.light !== "insufficient") {
      facts.push(
        `${symbol} ${name}台股燈號為「${lightLabel[stock.light] ?? stock.light}」（基準日 ${stock.date ?? lights?.asOf ?? "—"}，日線條件試算）${stock.indicators ? `：收盤 ${askFmtPrice(stock.indicators.close)} 元、MA20 ${askFmtPrice(stock.indicators.ma20)} 元、RSI ${stock.indicators.rsi.toFixed(1)}` : ""}。燈號是規則試算的事實標籤，不是個人化買賣建議；抄底觀察只是觀察旗標、不是買進訊號。`,
      );
      sources.push({
        label: "台股燈號（getTwSignalLights，日線規則試算）",
        date: stock.date ?? lights?.asOf ?? null,
      });
      dataDate = dataDate ?? stock.date ?? lights?.asOf ?? null;
    } else {
      facts.push(`${symbol} ${name}台股燈號目前資料不足或暫時無法取得，不猜燈號。`);
    }
  }

  if (wantExtras) {
    const extras = await loadFocusTwseExtras(ctx, symbol).catch(() => null);
    if (extras) {
      if (extras.valuation) {
        facts.push(
          `${symbol} 估值（${extras.valuation.date}）：本益比 ${extras.valuation.pe != null ? extras.valuation.pe.toFixed(2) : "—"}、殖利率 ${extras.valuation.dividendYield != null ? `${extras.valuation.dividendYield.toFixed(2)}%` : "—"}、股價淨值比 ${extras.valuation.pb != null ? extras.valuation.pb.toFixed(2) : "—"}。${extras.valuationNote}`,
        );
        dataDate = dataDate ?? extras.valuation.date;
      } else {
        facts.push(`${symbol} 估值查不到。${extras.valuationNote}`);
      }
      if (extras.margin && /融資|融券|券資比/.test(question)) {
        facts.push(
          `${symbol} 融資融券（${extras.margin.date}）：融資餘額 ${extras.margin.marginBalance != null ? `${askFmtInt(extras.margin.marginBalance)} 張` : "—"}（增減 ${extras.margin.marginDelta != null ? askFmtSigned(extras.margin.marginDelta) : "—"} 張），融券餘額 ${extras.margin.shortBalance != null ? `${askFmtInt(extras.margin.shortBalance)} 張` : "—"}，券資比 ${extras.margin.shortMarginRatioPct != null ? `${extras.margin.shortMarginRatioPct.toFixed(2)}%` : "—"}。`,
        );
      }
      if (extras.revenue) {
        facts.push(
          `${symbol} 月營收（${extras.revenue.yearMonth}）：${extras.revenue.revenueYi != null ? `${extras.revenue.revenueYi.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 億元` : "—"}，年增 ${askFmtPct(extras.revenue.yoyPct)}、月增 ${askFmtPct(extras.revenue.momPct)}，累計年增 ${askFmtPct(extras.revenue.cumYoyPct)}。${extras.revenueNote}`,
        );
      } else if (/營收/.test(question)) {
        facts.push(`${symbol} 月營收查不到。${extras.revenueNote}`);
      }
      sources.push({
        label: "觀察名單深入區證交所官方資料（BWIBBU／MI_MARGN／月營收）",
        date: dataDate,
      });
    } else {
      facts.push(`${symbol} 估值／融資融券／月營收資料暫時無法取得，不估算。`);
    }
  }

  if (wantFundamentals) {
    const fund = await loadFocusFundamentals(ctx, symbol).catch(() => null);
    if (fund) {
      const inc = fund.income;
      if (inc.latestLabel) {
        facts.push(
          `${symbol} 基本面（最新財報 ${inc.latestLabel}，${inc.industryLabel}）：單季 EPS ${inc.latestEpsSingle != null ? `${inc.latestEpsSingle.toFixed(2)} 元` : "待累積（上一季未存入，不拿累計冒充單季）"}，累計 EPS ${inc.latestEpsCum != null ? `${inc.latestEpsCum.toFixed(2)} 元` : "—"}；單季毛利率 ${inc.latestGrossMarginPct != null ? `${inc.latestGrossMarginPct.toFixed(1)}%` : "查不到"}。${inc.epsNote}`,
        );
      } else {
        facts.push(`${symbol} 財報基本面查不到。${inc.epsNote}`);
      }
      if (fund.revenue.latestYearMonth) {
        const latestPoint = fund.revenue.points[fund.revenue.points.length - 1];
        facts.push(
          `${symbol} 最新月營收 ${fund.revenue.latestYearMonth}：${latestPoint?.revenueYi != null ? `${latestPoint.revenueYi.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 億元` : "—"}，年增 ${askFmtPct(latestPoint?.yoyPct)}。${fund.revenue.sourceNote}`,
        );
      }
      sources.push({
        label: "觀察名單深入區基本面（綜合損益表／月營收官方資料）",
        date: fund.revenue.latestYearMonth,
      });
      dataDate = dataDate ?? fund.revenue.latestYearMonth;
    } else {
      facts.push(`${symbol} 基本面資料暫時無法取得，不估算。`);
    }
  }

  if (facts.length === 0) {
    const quotes = await latestQuoteBySymbol(ctx);
    const q = quotes.get(symbol);
    facts.push(
      q?.latest != null
        ? `${symbol} ${name}最新價 ${askFmtPrice(q.latest)} 元（${q.tradeDate} ${q.tradeTime}，漲跌幅 ${askFmtPct(q.changePct)}）。`
        : `${symbol} ${name}目前查不到報價，不估算。`,
    );
    if (q) {
      sources.push({ label: "證交所 MIS 即時行情", date: q.tradeDate });
      dataDate = q.tradeDate;
    }
  }
  return { facts, sources, dataDate, draft: facts.join("\n") };
}

const askInferenceSchema = z.object({
  answer: z.string().min(1).max(2500),
});

export async function answerAskQuestion(
  ctx: Ctx,
  question: string,
  history: AskHistoryItem[],
): Promise<AskOut> {
  const classified = classifyAskQuestion(question, history);
  // Follow-up symbol inheritance for categories that need one.
  let symbol = classified.symbol;
  if (!symbol && history.length > 0) {
    for (let i = history.length - 1; i >= 0 && !symbol; i--) {
      symbol = askSymbolIn(history[i]?.question ?? "");
    }
  }
  let gathered: AskFacts;
  switch (classified.category) {
    case "holdings":
      gathered = await askHoldingsFacts(ctx, question, symbol, classified.account);
      break;
    case "dividend":
      gathered = await askDividendFacts(ctx, question, symbol, classified.account);
      break;
    case "consensus":
      gathered = await askConsensusFacts(ctx, question, classified.methodNo);
      break;
    case "market":
      gathered = await askMarketFacts(ctx);
      break;
    case "calendar":
      gathered = await askCalendarFacts(ctx, question, symbol);
      break;
    case "stock":
      gathered = await askStockFacts(ctx, question, symbol, classified.unknownCode);
      break;
    default:
      gathered = {
        facts: [classified.unsupportedReason ?? "查不到。"],
        sources: [],
        dataDate: null,
        draft: classified.unsupportedReason ?? "查不到。",
      };
  }

  const sourceLine =
    gathered.sources.length > 0
      ? `資料日期：${gathered.dataDate ?? "見各項標示"}；來源：${gathered.sources.map((s) => s.label).join("、")}。`
      : null;

  let answer = gathered.draft;
  let aiOk = false;
  try {
    if (gathered.consensus) throw new Error("structured consensus");
    const historyText =
      history.length > 0
        ? history
            .slice(-3)
            .map((h) => `問：${h.question}\n答：${h.answer.slice(0, 400)}`)
            .join("\n")
        : "（無）";
    const prompt = `你是「我的台股」Space 的問答助手。使用者用繁體中文提問，你只能根據下方「事實」回答，全程繁體中文、白話。

排版（照做，不要寫成一大段文字牆）：
- 第一行先給結論：一句話直接回答問題，含關鍵數字。
- 之後明細逐項條列：每項一行、以「・」開頭，一行只放一件事（例如一檔、一筆、一個方法）。
- 補充說明或注意事項放最後，至多一小段。
- 不要在回答裡重複資料日期與來源，頁面會在回答下方頁尾統一顯示。

鐵則：
1. 數字一律照抄事實裡的寫法，不得四捨五入、不得換算單位（例如不要把元換成萬元）、不得新增事實裡沒有的數字、日期或事件。
2. 事實說查不到、待更新或沒有紀錄時，就老實說查不到，不要猜、不要用其他數字代替。
3. 不給個人化買賣建議、不給買點賣點、不預測個股未來股價；八法方向只能轉述事實裡已鎖定的方向與共識，並標明目標日與初估／定案。
4. 不要提及你是 AI 模型、不要解釋你的推理過程。

問題分類：${ASK_CATEGORY_LABEL[classified.category]}
先前對話（只用來理解追問指涉，數字以本次事實為準）：
${historyText}

使用者問題：${question}

事實：
${gathered.facts.map((f, i) => `${i + 1}. ${f}`).join("\n")}
${sourceLine ? `\n${sourceLine}` : ""}`;
    const result = await ctx.inference.complete(prompt, {
      schema: askInferenceSchema,
    });
    const candidate = result.answer.trim();
    const adviceLike =
      classified.category !== "unsupported" &&
      /建議(買|賣|加碼|減碼)|可以買進|值得買|買點在|賣點在|停損設|停利設/.test(candidate);
    if (
      candidate &&
      !adviceLike &&
      askAnswerNumbersOk(candidate, `${gathered.facts.join("\n")}\n${question}\n${sourceLine ?? ""}`)
    ) {
      answer = candidate;
      aiOk = true;
    }
  } catch {
    // AI unavailable: the deterministic fact draft below is the
    // answer — same numbers, plainer wording, never a heuristic
    // stand-in for the data itself.
    aiOk = false;
  }
  return {
    ok: true,
    category: classified.category,
    categoryLabel: ASK_CATEGORY_LABEL[classified.category],
    symbol,
    answer,
    facts: gathered.facts,
    sources: gathered.sources,
    dataDate: gathered.dataDate,
    aiOk,
    consensus: gathered.consensus ?? null,
  };
}

// --- 晨間筆記持股合計 (added 2026-12-13) -------------------------------
// Totals only, for the 日報 page's 晨間筆記「持股異動」segment: the
// morning-briefing rule is 總市值 + 未實現損益 with no individual
// holdings listed, so this loader never returns per-stock rows.
// Same口徑 as the 持股 page overview and 問一問 (askHoldingsFacts):
// synced-checkpoint base positions （帳號一 / 帳號二, personal-sync)
// adjusted by manual real trades past each checkpoint, marked with the
// latest stored quote per symbol; unified missing-quote
// semantics (P1): an account total is null （不可得） while any
// holding is unquoted (quotedMarketValue discloses the partial
// sum), and the combined line is null unless both accounts are
// complete. When complete, P/L is against the full cost sum.
// The combined line is the two accounts added,
// labelled as such on the page （持股總覽仍分開列示）.
const holdingsTotalsAccountOut = z.object({
  account: z.string(),
  // Null （不可得） while any holding in the account is unquoted
  // (unified missing-quote semantics, P1); quotedMarketValue is
  // the quoted subset's partial sum for disclosure only.
  totalMarketValue: z.number().nullable(),
  quotedMarketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
  quotedCount: z.number(),
  holdingCount: z.number(),
});
export const holdingsTotalsResponse = z.object({
  ok: z.boolean(),
  totalMarketValue: z.number().nullable(),
  quotedMarketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
  quotedCount: z.number(),
  holdingCount: z.number(),
  // Newest quote trade date behind the totals (null when no quote).
  quoteDate: z.string().nullable(),
  accounts: z.array(holdingsTotalsAccountOut),
});
export type HoldingsTotalsOut = z.infer<typeof holdingsTotalsResponse>;

export async function loadHoldingsTotals(ctx: Ctx): Promise<HoldingsTotalsOut> {
  const db = ctx.db<typeof schema>();
  const [quotes, tradeRows] = await Promise.all([
    latestQuoteBySymbol(ctx),
    db.select().from(schema.realTrades),
  ]);
  const accountBases = personalAccountBases(ctx);
  let quoteDate: string | null = null;
  const accounts = accountBases.map(({ account, base }) => {
    const symbols = new Set<string>([
      ...Object.keys(base),
      ...tradeRows
        .filter((t) => brokerAccountLabel(t.account) === account)
        .map((t) => t.symbol),
    ]);
    let holdingCount = 0;
    let quotedCount = 0;
    let totalMarketValue = 0;
    let fullCost = 0;
    let quotedCost = 0;
    for (const sym of symbols) {
      const basePos = base[sym];
      const adj = adjustPosition(
        basePos ?? { shares: 0, avgCost: 0 },
        tradeRows.filter(
          (t) =>
            brokerAccountLabel(t.account) === account &&
            t.symbol === sym &&
            t.id > ctx.personal.checkpointThrough(account, sym),
        ),
      );
      if (adj.shares <= 0) continue;
      holdingCount += 1;
      const cost = adj.shares * adj.avgCost;
      fullCost += cost;
      const quote = quotes.get(sym);
      const price = quote?.latest ?? null;
      if (price != null) {
        quotedCount += 1;
        totalMarketValue += adj.shares * price;
        quotedCost += cost;
        if (quote?.tradeDate && (!quoteDate || quote.tradeDate > quoteDate)) {
          quoteDate = quote.tradeDate;
        }
      }
    }
    const allQuoted = holdingCount > 0 && quotedCount === holdingCount;
    // Unified missing-quote semantics (P1): totals null while any
    // holding is unquoted; quotedMarketValue discloses the partial
    // sum. All-quoted arithmetic (mv vs full cost) is unchanged.
    const quotedMv = quotedCount > 0 ? round2(totalMarketValue) : null;
    const mv = allQuoted ? quotedMv : null;
    const pnl = mv != null ? round2(mv - fullCost) : null;
    return {
      account,
      totalMarketValue: mv,
      quotedMarketValue: quotedMv,
      unrealizedPnl: pnl,
      unrealizedPct:
        pnl != null && fullCost > 0 ? round2((pnl / fullCost) * 100) : null,
      quotedCount,
      holdingCount,
      costBasis: fullCost,
      quotedCost,
    };
  });
  // Combined total only when EVERY account is fully quoted;
  // otherwise null with the partial quoted sum disclosed.
  const allComplete = accounts.every((a) => a.totalMarketValue != null);
  const combinedMv = allComplete
    ? round2(accounts.reduce((s, a) => s + (a.totalMarketValue ?? 0), 0))
    : null;
  const combinedQuotedMv = accounts.some((a) => a.quotedMarketValue != null)
    ? round2(accounts.reduce((s, a) => s + (a.quotedMarketValue ?? 0), 0))
    : null;
  const combinedPnl =
    combinedMv != null
      ? round2(accounts.reduce((s, a) => s + (a.unrealizedPnl ?? 0), 0))
      : null;
  const combinedCostBasis = accounts.reduce((s, a) => s + a.costBasis, 0);
  return {
    ok: true,
    totalMarketValue: combinedMv,
    quotedMarketValue: combinedQuotedMv,
    unrealizedPnl: combinedPnl,
    unrealizedPct:
      combinedPnl != null && combinedCostBasis > 0
        ? round2((combinedPnl / combinedCostBasis) * 100)
        : null,
    quotedCount: accounts.reduce((s, a) => s + a.quotedCount, 0),
    holdingCount: accounts.reduce((s, a) => s + a.holdingCount, 0),
    quoteDate,
    accounts: accounts.map(
      ({ costBasis: _costBasis, quotedCost: _quotedCost, ...rest }) => rest,
    ),
  };
}
