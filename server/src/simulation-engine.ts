import {
  FLAT_BAND,
  clamp,
  loadMethodParams,
  methodParamDefOut,
  methodParamLogOut,
  parseParamsJson,
  type ParamDef,
} from "./shared-model-params";
import {
  labels as methodNames,
} from "./strategy-registry";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import { ensureSimSeed } from "./market-simulation-seed";
import { fetchStockDayCloses, loadChannelSignal } from "./market-channel-inputs";
import { fetchTwYearBars } from "./market-taiwan-bars";
import { loadPortfolio } from "./market-portfolio-archive";
import { loadStrategyBars } from "./market-strategy-bars";
import {
  CHANNEL_KEY,
  CHANNEL_VOTE_START,
  SIM_FEE_DISCOUNT,
  channelTriggers,
  loadChannelStateRow,
  maxAffordableShares,
  monthsCovering,
  replayPositionsFromTrades,
  simAccountPositions,
  type ChannelDayState,
  type SimAccountRow,
  upsertSimSnapshot,
} from "./shared-simulation-engine";
import {
  STARTING_CASH,
  ensurePortfolioState,
  latestQuoteBySymbol,
  loadQuoteHealth,
  quoteOut,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  isoAddDays,
} from "./shared-etf-history";
import {
  and,
  asc,
  desc,
  eq,
  lt,
} from "drizzle-orm";
import {
  realCommission,
} from "./engine";

// ---------------------------------------------------------------------------
// Sim-account parameters （模擬帳戶參數・手動調整， added 2026-12-09)
//
// Each strategy-comparison account's key parameters are tunable from
// its own panel on the 模擬交易 page (updateSimAccountParams),
// stored in sim_account_params and logged in sim_account_param_log
// — the same shape as the 成績 page's method parameters, but a
// separate layer: these steer the paper accounts only, never the
// prediction methods or the backtest templates. Defaults below are
// exactly the values the accounts have always run with (they mirror
// DEFAULT_STRATEGY_PARAMS), so an untouched artifact behaves
// identically. runSimCheckpoint reads the active set at each
// checkpoint, so a saved change steers FUTURE checkpoints only —
// executed trades, snapshots and history are never recomputed.
// The weekly account's flat band falls back to 方法6's own flat
// band (method_params) until the account has a stored value of its
// own; the hht account's follow thresholds gate the account's trades
// on top of 方法7's locks, whose own thresholds are untouched.
// Buy-and-hold's only tunable parameter is its opening investment
// ratio (added 2026-12-10, user request): it is read only at the
// era's opening buy, so a change applies at the NEXT restart —
// the current generation is never affected.

export type SimAccountKey =
  | "gp_model"
  | "ma_cross"
  | "dca"
  | "buyhold"
  | "weekly"
  | "hht"
  | "bbands"
  | "channel";
export const SIM_ACCOUNT_KEYS: SimAccountKey[] = [
  "gp_model",
  "ma_cross",
  "dca",
  "buyhold",
  "weekly",
  "hht",
  "bbands",
  "channel",
];

export const SIM_PARAM_DEFS: Record<
  SimAccountKey,
  { label: string; note: string; defs: ParamDef[] }
> = {
  gp_model: {
    label: methodNames.gp,
    note: "技術子模型上漲機率達到進場門檻時現金全數買進 0050、跌到出場門檻時全數賣出轉現金，介於中間維持現狀。門檻調整只影響之後的檢查點。",
    defs: [
      { key: "gpEntry", label: "進場門檻（上漲機率 ≥ %）", min: 51, max: 95, step: 1, def: 55, decimals: 0 },
      { key: "gpExit", label: "出場門檻（上漲機率 ≤ %）", min: 5, max: 49, step: 1, def: 45, decimals: 0 },
    ],
  },
  ma_cross: {
    label: "雙均線交叉（DMAC）",
    note: "21 檔逐檔以短／長均線交叉決定進出：黃金交叉買進至等權重目標、死亡交叉全數賣出。天數調整後均線改用新天數計算，只影響之後的檢查點。",
    defs: [
      { key: "fastPeriod", label: "短均線天數（SMA・日）", min: 2, max: 60, step: 1, def: 10, decimals: 0 },
      { key: "slowPeriod", label: "長均線天數（SMA・日）", min: 10, max: 250, step: 1, def: 50, decimals: 0 },
    ],
  },
  dca: {
    label: "定期定額（DCA）",
    note: "每月第一個交易日的 09:05 檢查點以此金額買進 0050（整數股數、餘額留現金）。金額調整自下一個月的月投起適用，本月已買進的不重算。",
    defs: [
      { key: "dcaAmount", label: "每月投入金額（NT$）", min: 1000, max: 200000, step: 500, def: 10000, decimals: 0 },
    ],
  },
  buyhold: {
    label: "買進持有（對照基準）",
    note: "開局投入比例決定開局買多少：重新開局後的第一個檢查點，以「比例 × NT$1,000,000」買進 0050（整張為單位，不足一張的零頭留現金），其餘現金保留、永不交易。此參數下次重新開局時生效，目前這一代不受影響。",
    defs: [
      { key: "openRatio", label: "開局投入比例（%）", min: 50, max: 100, step: 5, def: 100, decimals: 0 },
    ],
  },
  weekly: {
    label: methodNames.weekly,
    note: "本帳戶以兩窗口平均期望值對持平帶判方向：超過 +帶寬判偏漲（買進持有）、低於 −帶寬判偏跌（轉現金）、帶內維持現狀。未在參數區儲存過時，帶寬跟隨成績頁方法 6 的持平帶；在此儲存後本帳戶改用自己儲存的值，方法 6 本身的鎖定與驗收不受影響。",
    defs: [
      { key: "flatBand", label: "持平帶寬（±%）", min: 0.05, max: 1, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  hht: {
    label: methodNames.hht,
    note: "本帳戶跟隨方法 7 每日鎖定的方向，但另有跟進門檻：偏漲鎖定的機率未達買進門檻、或偏跌鎖定的機率未達賣出門檻時，該日維持現狀不交易。方法 7 本身的鎖定與門檻（成績頁）不受影響；鎖定未記錄機率時只依方向跟進。",
    defs: [
      { key: "buyThreshold", label: "偏漲跟進門檻（鎖定機率 ≥ %）", min: 51, max: 90, step: 1, def: 55, decimals: 0 },
      { key: "sellThreshold", label: "偏跌跟進門檻（鎖定機率 ≤ %）", min: 10, max: 49, step: 1, def: 45, decimals: 0 },
    ],
  },
  bbands: {
    label: methodNames.bbands,
    note: "以 0050 日線收盤計算布林帶：檢查點價格下穿下軌買進、上穿上軌賣出。天數與標準差倍數調整只影響之後的檢查點。",
    defs: [
      { key: "bbPeriod", label: "均線天數（日）", min: 5, max: 60, step: 1, def: 20, decimals: 0 },
      { key: "bbMult", label: "標準差倍數（σ）", min: 0.5, max: 4, step: 0.1, def: 2, decimals: 1 },
    ],
  },
  channel: {
    label: "轉折通道",
    // Fixed by the strategy report (ATR 14, five-k vote from the
    // 2026-12-21 signal, 1.5x / 0.5x, rebalance band 0.1) — no
    // tunable panel, like the mantra account's rules are the
    // mantras themselves.
    note: "參數照轉折通道策略報告固定：ATR 14 天、五 k 投票（k=1.5／2／2.5／3／4 五套狀態機，≥3 票偏多；2026-12-21 收盤訊號起生效，之前為單一 k=3）、偏多 1.5 倍／偏空 0.5 倍、實際倍數偏離目標超過 0.1 才再平衡、再平衡滑價固定 5 bps（買入收盤價×1.0005、賣出×0.9995，與手續費分開記錄），沒有可調參數。五 k 投票的驗證依據與每日訊號鎖定紀錄見「範本帳本」分類的轉折通道帳本明細。",
    defs: [],
  },
};

/** The merge base for one sim account: the declared defaults, with
 *  the weekly account's flat band defaulting to 方法6's active
 *  flat band until the account stores its own value. */
export async function simParamBase(
  ctx: Ctx,
  key: SimAccountKey,
): Promise<Record<string, number>> {
  const base: Record<string, number> = {};
  for (const d of SIM_PARAM_DEFS[key].defs) base[d.key] = d.def;
  if (key === "weekly") {
    const mp = await loadMethodParams(ctx);
    base.flatBand = mp.weekly.flatBand ?? FLAT_BAND;
  }
  return base;
}

/** Clamp / snap an arbitrary stored or submitted sim-parameter
 *  object to the account's declared ranges over the given base;
 *  unknown keys are dropped. DMAC keeps fast < slow. */
export function sanitizeSimParams(
  key: SimAccountKey,
  raw: unknown,
  base: Record<string, number>,
): Record<string, number> {
  const out = { ...base };
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    for (const d of SIM_PARAM_DEFS[key].defs) {
      const v = rec[d.key];
      if (typeof v === "number" && Number.isFinite(v)) {
        const clamped = clamp(v, d.min, d.max);
        const steps = Math.round((clamped - d.min) / d.step);
        out[d.key] = Math.round((d.min + steps * d.step) * 1000) / 1000;
      }
    }
  }
  if (key === "ma_cross") {
    const fast = out.fastPeriod ?? 10;
    const slow = out.slowPeriod ?? 50;
    if (fast >= slow) out.fastPeriod = Math.max(2, slow - 1);
  }
  return out;
}

/** The active parameter set of every sim account (stored values
 *  merged over the defaults / fallbacks). */
export async function loadSimAccountParams(
  ctx: Ctx,
): Promise<Record<SimAccountKey, Record<string, number>>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.simAccountParams);
  const out = {} as Record<SimAccountKey, Record<string, number>>;
  for (const key of SIM_ACCOUNT_KEYS) {
    const base = await simParamBase(ctx, key);
    const row = rows.find((r) => r.accountKey === key);
    out[key] = sanitizeSimParams(
      key,
      row ? parseParamsJson(row.params) : null,
      base,
    );
  }
  return out;
}

export const simPositionOut = z.object({
  symbol: z.string(),
  name: z.string(),
  shares: z.number(),
  avgCost: z.number(),
  latestPrice: z.number().nullable(),
  // Null when no usable quote: an unquoted position is never
  // valued at cost (that would fake a market value and a zero
  // unrealized P&L).
  marketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
});

export const simTradeOut = z.object({
  id: z.number(),
  date: z.string(),
  checkpoint: z.string(),
  symbol: z.string(),
  name: z.string(),
  side: z.enum(["buy", "sell"]),
  shares: z.number(),
  price: z.number(),
  amount: z.number(),
  commission: z.number(),
  tax: z.number(),
  // Slippage assumption behind the execution price （轉折通道
  // rebalances: 5 bps vs the reference close), recorded
  // separately from commission/tax. 0 / null when none applied.
  referencePrice: z.number().nullable(),
  slippageBps: z.number(),
  slippageAmount: z.number(),
  cashAfter: z.number(),
  realizedPnl: z.number().nullable(),
  signal: z.string(),
  note: z.string().nullable(),
});

// One closed generation of a strategy-comparison account, frozen
// at its manual restart (same shape as the mantra archive the page
// already renders). Trades/curve are read back from the era's own
// rows, never recomputed.
const simArchiveOut = z.object({
  era: z.number(),
  startDate: z.string(),
  endDate: z.string(),
  startingCash: z.number(),
  openingTotal: z.number(),
  finalCash: z.number(),
  finalPositionsValue: z.number(),
  finalTotalAssets: z.number(),
  // Symbols that had no quote at the archive settlement: the
  // final values above then cover only the quoted positions
  // (partial totals, never cost-valued) and returnPct is null.
  staleSymbols: z.array(z.string()),
  returnPct: z.number().nullable(),
  positions: z.array(
    z.object({
      symbol: z.string(),
      name: z.string(),
      shares: z.number(),
      avgCost: z.number(),
    }),
  ),
  trades: z.array(simTradeOut),
  curve: z.array(z.object({ date: z.string(), total: z.number() })),
});

// 轉折通道 account's daily-close signal state (null on every other
// account): the channel as of the latest completed session, the
// target / actual multiples, the trigger prices that would change
// the signal, and the recent switch history. All figures are the
// paper account's own strategy state — no trading advice.
const simChannelOut = z.object({
  // Session the signal was computed at (its close).
  signalDate: z.string(),
  indexClose: z.number(),
  // 14-day mean log true range (e.g. 0.0417 = 4.17%/day).
  atr: z.number(),
  lower: z.number(),
  mid: z.number(),
  upper: z.number(),
  // "in" | "upbreak" | "downbreak" plus its zh-TW label.
  mode: z.string(),
  modeLabel: z.string(),
  // Signal rule in force at signalDate ("k3" / "vote5"), the
  // bullish vote count among the five k machines, the vote's own
  // target, and each voter's channel state. The lower/mid/upper
  // above are the k=3 reference channel.
  rule: z.string(),
  votes: z.number(),
  voteTarget: z.number(),
  voteStartDate: z.string(),
  voters: z.array(
    z.object({
      k: z.number(),
      target: z.number(),
      lower: z.number(),
      mid: z.number(),
      upper: z.number(),
      mode: z.string(),
      tracking: z.string(),
      candidate: z.number(),
      candidateDate: z.string(),
    }),
  ),
  // Target multiple from the latest signal (0.5 / 1.5) and the
  // account's actual multiple at the displayed valuations.
  targetMultiple: z.number(),
  actualMultiple: z.number().nullable(),
  // Candidate extreme being tracked ("up" high / "down" low).
  tracking: z.string(),
  candidate: z.number(),
  candidateDate: z.string(),
  // Trigger prices: closing beyond / at these levels changes (or
  // confirms) the signal; result states the resulting target.
  triggers: z.array(
    z.object({
      condition: z.string(),
      price: z.number(),
      result: z.string(),
    }),
  ),
  lastSwitchDate: z.string().nullable(),
  switches: z.array(
    z.object({
      date: z.string(),
      to: z.number(),
      close: z.number(),
      rule: z.string(),
      votes: z.number(),
    }),
  ),
  // Rebalance slippage assumption in bps (buy close x (1+bps),
  // sell close x (1-bps)); the cost is recorded per trade,
  // separately from commission.
  slippageBps: z.number(),
  // Daily signal locks accumulated since go-live (2026-12-14):
  // frozen after each session's close, never backfilled.
  signalLocks: z.object({
    count: z.number(),
    firstDate: z.string().nullable(),
    latestDate: z.string().nullable(),
    recent: z.array(
      z.object({
        date: z.string(),
        direction: z.string(),
        // Rule the lock was written under ("k3" / "vote5") and
        // its bullish vote count (null for k3 locks).
        rule: z.string(),
        votes: z.number().nullable(),
        targetMultiple: z.number(),
        lower: z.number(),
        mid: z.number(),
        upper: z.number(),
        indexClose: z.number(),
        triggers: z.array(
          z.object({
            condition: z.string(),
            price: z.number(),
            result: z.string(),
          }),
        ),
      }),
    ),
  }),
});

export const simAccountOut = z.object({
  key: z.string(),
  label: z.string(),
  ruleNote: z.string(),
  startDate: z.string(),
  startingCash: z.number(),
  openingTotal: z.number(),
  // Current generation (1 = original opening; +1 per manual
  // restart) and every closed generation, newest first.
  era: z.number(),
  archives: z.array(simArchiveOut),
  commonBase: z.number().nullable(),
  cash: z.number(),
  // Null when any held position has no usable quote: the total
  // is then unknown (partial), not the cash plus cost-valued
  // positions. staleSymbols names the unquoted positions and
  // quotedCount counts the valued ones.
  positionsValue: z.number().nullable(),
  totalAssets: z.number().nullable(),
  quotedCount: z.number(),
  staleSymbols: z.array(z.string()),
  returnSinceStartPct: z.number().nullable(),
  commonReturnPct: z.number().nullable(),
  maxDrawdownPct: z.number().nullable(),
  tradeCount: z.number(),
  positions: z.array(simPositionOut),
  trades: z.array(simTradeOut),
  curve: z.array(z.object({ date: z.string(), total: z.number() })),
  // Whether this account is ranked in the 策略比較 table: all
  // eight accounts are, the mantra account included (its current
  // era 1 opened 2026-12-09 on the same starting line).
  // restartDate is legacy and always null now.
  inComparison: z.boolean(),
  restartDate: z.string().nullable(),
  // Per-account parameter panel (模擬帳戶參數）: definitions, the
  // active values, the panel note and the recent change log. Empty
  // for the mantra account (its rules are the mantras themselves).
  paramDefs: z.array(methodParamDefOut),
  params: z.record(z.string(), z.number()),
  paramNote: z.string(),
  paramLog: z.array(methodParamLogOut),
  // 轉折通道 signal state; null on every other account.
  channel: simChannelOut.nullable(),
});

export const simAccountsResponse = z.object({
  accounts: z.array(simAccountOut),
  seeded: z.boolean(),
  commonStart: z.string(),
});

export const simWriteResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  actions: z.array(z.string()),
});

/** Close price of a watchlist symbol on an exact past date: the
 * cached MIS quote first when its trade date matches (exact and
 * instant — the normal case for the most recent session), otherwise
 * the same bar loaders the backtest engine uses. */
export async function closePriceOn(
  ctx: Ctx,
  symbol: string,
  date: string,
): Promise<number | null> {
  if (symbol === "00631L") {
    // Sim-only symbol: TWSE STOCK_DAY close, split-restated.
    const closes = await fetchStockDayCloses(
      symbol,
      monthsCovering(date, date),
    ).catch(() => new Map<string, number>());
    return closes.get(date) ?? null;
  }
  const quotes = await latestQuoteBySymbol(ctx);
  const q = quotes.get(symbol);
  if (q && q.tradeDate === date && q.latest != null) return q.latest;
  try {
    const bars = await loadStrategyBars(
      ctx,
      symbol,
      isoAddDays(date, -10),
      isoAddDays(date, 3),
      "none",
    );
    const row = bars.rows.find((r) => r.date === date);
    if (row && row.close > 0) return row.close;
  } catch {
    // no price available for that date
  }
  return null;
}

/** Shared valuation for every sim-account money path (read,
 *  archive settlement, DMAC equity, checkpoint snapshot, manual-
 *  trade snapshot). A position with no usable quote gets a null
 *  market value / unrealized P&L — never its cost dressed up as a
 *  market value with a zero P&L — and is named in staleSymbols;
 *  positionsValue / totalAssets are then null (partial: only the
 *  quoted positions are summed into quotedValue), so no caller can
 *  present a cost-based total as a real one. Callers that must
 *  persist a number (snapshots, archives) store quotedValue and
 *  flag the row stale with staleSymbols. */
export function valueSimPositions<
  T extends { symbol: string; shares: number; avgCost: number },
>(positions: T[], priceOf: (symbol: string) => number | null) {
  const valued = positions
    .filter((p) => p.shares > 0)
    .map((p) => {
      const latestPrice = priceOf(p.symbol);
      const marketValue =
        latestPrice != null ? round2(latestPrice * p.shares) : null;
      const unrealizedPnl =
        marketValue != null
          ? round2(marketValue - p.avgCost * p.shares)
          : null;
      return {
        ...p,
        latestPrice,
        marketValue,
        unrealizedPnl,
        unrealizedPct:
          unrealizedPnl != null && p.avgCost > 0
            ? Math.round((unrealizedPnl / (p.avgCost * p.shares)) * 10000) /
              100
            : null,
      };
    });
  const staleSymbols = valued
    .filter((p) => p.marketValue == null)
    .map((p) => p.symbol);
  const quotedValue = round2(
    valued.reduce((sum, p) => sum + (p.marketValue ?? 0), 0),
  );
  const positionsValue = staleSymbols.length === 0 ? quotedValue : null;
  return {
    valued,
    quotedValue,
    positionsValue,
    staleSymbols,
    quotedCount: valued.length - staleSymbols.length,
    totalAssets: (cash: number): number | null =>
      positionsValue != null ? round2(cash + positionsValue) : null,
  };
}

async function replayMantraPositions(
  ctx: Ctx,
  era: number,
): Promise<Array<{ symbol: string; name: string; shares: number; avgCost: number }>> {
  const db = ctx.db<typeof schema>();
  const trades = await db
    .select()
    .from(schema.portfolioTrades)
    .where(eq(schema.portfolioTrades.era, era))
    .orderBy(asc(schema.portfolioTrades.id));
  return replayPositionsFromTrades(
    trades.map((t) => ({
      symbol: t.symbol,
      name: t.name,
      side: t.side,
      shares: t.shares,
      cost: t.amount,
    })),
  );
}

export async function replaySimPositions(
  ctx: Ctx,
  accountKey: string,
  era: number,
): Promise<Array<{ symbol: string; name: string; shares: number; avgCost: number }>> {
  const db = ctx.db<typeof schema>();
  const trades = await db
    .select()
    .from(schema.simTrades)
    .where(
      and(
        eq(schema.simTrades.accountKey, accountKey),
        eq(schema.simTrades.era, era),
      ),
    )
    .orderBy(asc(schema.simTrades.id));
  return replayPositionsFromTrades(
    trades.map((t) => ({
      symbol: t.symbol,
      name: t.name,
      side: t.side,
      shares: t.shares,
      cost: t.amount + t.commission,
    })),
  );
}

/** Sim-account counterpart of repairInterruptedMantraRestart: an
 *  account whose CURRENT era already has a sim_account_archives
 *  row but whose era was never flipped (and whose positions are
 *  already gone) gets its restart completed — era flipped, cash
 *  reset to the account's starting cash, opening snapshot written.
 *  The archive row is never rewritten and the era is re-read
 *  before flipping, so the repair is idempotent. The reverse
 *  half-state — era flipped, the closing generations' positions
 *  delete never ran — is also completed here: rows from eras
 *  before the current one are exactly what restartSimAccount's
 *  final delete removes (reads are era-filtered, so they were
 *  invisible, but leaving them forever made the torn state
 *  indistinguishable from a finished restart). */
export async function repairInterruptedSimRestarts(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const accounts = await db.select().from(schema.simAccounts);
  const today = taipeiNowParts().today;
  for (const acc of accounts) {
    await db
      .delete(schema.simPositions)
      .where(
        and(
          eq(schema.simPositions.accountKey, acc.key),
          lt(schema.simPositions.era, acc.era),
        ),
      );
    const archiveRows = await db
      .select()
      .from(schema.simAccountArchives)
      .where(
        and(
          eq(schema.simAccountArchives.accountKey, acc.key),
          eq(schema.simAccountArchives.era, acc.era),
        ),
      )
      .limit(1);
    const archive = archiveRows[0];
    if (!archive) continue;
    const positions = await simAccountPositions(ctx, acc.key);
    if (positions.some((p) => p.shares > 0)) continue;
    const freshRows = await db
      .select()
      .from(schema.simAccounts)
      .where(eq(schema.simAccounts.key, acc.key))
      .limit(1);
    const fresh = freshRows[0];
    if (!fresh || fresh.era !== acc.era) continue;
    // Date the new era from the archive's endDate, not the repair
    // day (same reasoning as repairInterruptedMantraRestart):
    // endDate is the original restart day or the closing era's
    // last snapshot day. Capped at today against stray future rows.
    const restartDate =
      archive.endDate && archive.endDate <= today ? archive.endDate : today;
    await db
      .update(schema.simAccounts)
      .set({
        cash: acc.startingCash,
        openingValue: 0,
        openingTotal: acc.startingCash,
        startDate: restartDate,
        era: acc.era + 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.simAccounts.id, acc.id));
    await upsertSimSnapshot(
      ctx,
      acc.key,
      restartDate,
      acc.startingCash,
      0,
      acc.startingCash,
      acc.era + 1,
    );
  }
}

/** One template account's closed generations (newest first) with
 *  their trades and snapshot curves, read back exactly as recorded
 *  — the sim-side counterpart of loadMantraArchive. */
export async function loadSimArchives(
  ctx: Ctx,
  accountKey: string,
): Promise<z.infer<typeof simArchiveOut>[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.simAccountArchives)
    .where(eq(schema.simAccountArchives.accountKey, accountKey))
    .orderBy(desc(schema.simAccountArchives.era));
  if (rows.length === 0) return [];
  const allTrades = await db
    .select()
    .from(schema.simTrades)
    .where(eq(schema.simTrades.accountKey, accountKey))
    .orderBy(desc(schema.simTrades.id));
  const snaps = await db
    .select()
    .from(schema.simSnapshots)
    .where(eq(schema.simSnapshots.accountKey, accountKey))
    .orderBy(asc(schema.simSnapshots.date));
  return rows.map((row) => {
    let positions: z.infer<typeof simArchiveOut>["positions"] = [];
    let staleSymbols: string[] = [];
    try {
      const parsed = JSON.parse(row.positionsJson) as unknown;
      // Current shape: { positions, staleSymbols } (staleSymbols =
      // positions unquoted at settlement, excluded from the final
      // totals). Legacy rows stored the bare positions array.
      const rawPositions = Array.isArray(parsed)
        ? parsed
        : typeof parsed === "object" &&
            parsed !== null &&
            Array.isArray((parsed as { positions?: unknown }).positions)
          ? ((parsed as { positions: unknown[] }).positions as unknown[])
          : null;
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        Array.isArray((parsed as { staleSymbols?: unknown }).staleSymbols)
      ) {
        staleSymbols = (
          parsed as { staleSymbols: unknown[] }
        ).staleSymbols.filter(
          (x): x is string => typeof x === "string",
        );
      }
      if (rawPositions) {
        positions = rawPositions
          .filter(
            (p): p is { symbol: string; name: string; shares: number; avgCost: number } =>
              typeof p === "object" &&
              p !== null &&
              typeof (p as { symbol?: unknown }).symbol === "string" &&
              typeof (p as { shares?: unknown }).shares === "number",
          )
          .map((p) => ({
            symbol: p.symbol,
            name: typeof p.name === "string" ? p.name : p.symbol,
            shares: p.shares,
            avgCost: typeof p.avgCost === "number" ? p.avgCost : 0,
          }));
      }
    } catch {
      positions = [];
    }
    return {
      era: row.era,
      startDate: row.startDate,
      endDate: row.endDate,
      startingCash: row.startingCash,
      openingTotal: row.openingTotal,
      finalCash: row.finalCash,
      finalPositionsValue: row.finalPositionsValue,
      finalTotalAssets: row.finalTotalAssets,
      staleSymbols,
      // A partial (some positions unquoted) final total has no
      // honest return percentage.
      returnPct:
        staleSymbols.length === 0 && row.openingTotal > 0
          ? Math.round(
              ((row.finalTotalAssets - row.openingTotal) / row.openingTotal) *
                10000,
            ) / 100
          : null,
      positions,
      trades: allTrades
        .filter((t) => t.era === row.era)
        .map((t) => ({
          id: t.id,
          date: t.date,
          checkpoint: t.checkpoint,
          symbol: t.symbol,
          name: t.name,
          side: t.side,
          shares: t.shares,
          price: t.price,
          amount: t.amount,
          commission: t.commission,
          tax: t.tax,
          referencePrice: t.referencePrice,
          slippageBps: t.slippageBps,
          slippageAmount: t.slippageAmount,
          cashAfter: t.cashAfter,
          realizedPnl: t.realizedPnl,
          signal: t.signal,
          note: t.note,
        })),
      curve: snaps
        .filter(
          (s) =>
            s.era === row.era &&
            s.date >= row.startDate &&
            s.date <= row.endDate,
        )
        .map((s) => ({ date: s.date, total: s.totalAssets })),
    };
  });
}

/** Manual restart of the 口訣策略 account (its own button on the
 *  模擬交易 page): freeze the current era into mantra_archives at
 *  its LIVE totals, clear positions, reset cash to NT$1,000,000 and
 *  open the next era today. The final totals are valued at the
 *  restart moment, and it works for any era. This is the only
 *  restart path — there is no scheduled or lazy restart. */
export async function restartMantraAccount(
  ctx: Ctx,
  today: string,
): Promise<{ ok: boolean; message: string }> {
  const db = ctx.db<typeof schema>();
  const pf = await loadPortfolio(ctx);
  const state = await ensurePortfolioState(ctx);
  // The era being archived is the one pf was valued from; if a
  // concurrent restart flipped the era between the two reads, the
  // flip below (era-conditioned) fails and this call reports
  // 已重啟 instead of archiving the fresh era.
  const closedEra = pf.era;
  const startDate = pf.openDate;
  // Concurrent-duplicate guard: an era opened today with no
  // trades and untouched cash has nothing to archive. A second
  // restart that only reads state after the first restart's flip
  // lands here (closedEra is the brand-new era) and must not
  // archive the empty era and skip a generation; duplicates that
  // read the same era before the flip are caught by the
  // era-conditioned flip below.
  if (
    state.era === closedEra &&
    state.eraStartDate === today &&
    pf.trades.length === 0 &&
    pf.cash === STARTING_CASH
  ) {
    return {
      ok: true,
      message: `口訣策略本代帳本（era ${closedEra}）今日才開局且尚無交易、現金未動，沒有需要封存的內容，未重複重新開局。`,
    };
  }
  const snaps = await db
    .select()
    .from(schema.simSnapshots)
    .where(eq(schema.simSnapshots.accountKey, "mantra"))
    .orderBy(asc(schema.simSnapshots.date));
  // If the closing era already has a snapshot dated today, the
  // archive must end today — otherwise the archived curve loses
  // its final day. The fallback is era-filtered too: a snapshot
  // from another generation must never date this archive.
  const endDate = snaps.some((s) => s.era === closedEra && s.date === today)
    ? today
    : ([...snaps]
        .reverse()
        .find(
          (s) =>
            s.era === closedEra && s.date >= startDate && s.date < today,
        )?.date ?? startDate);
  const existing = await db
    .select()
    .from(schema.mantraArchives)
    .where(eq(schema.mantraArchives.era, closedEra))
    .limit(1);
  if (!existing[0]) {
    let archivePositions = pf.positions.map((p) => ({
      symbol: p.symbol,
      name: p.name,
      shares: p.shares,
      avgCost: p.avgCost,
    }));
    let rebuiltNote = "";
    if (archivePositions.length === 0) {
      // Live positions already gone (torn earlier restart): rebuild
      // the final holdings from the closing era's trade history.
      const rebuilt = await replayMantraPositions(ctx, closedEra);
      if (rebuilt.length > 0) {
        archivePositions = rebuilt;
        rebuiltNote =
          "（最終持股表已遺失，本列持股係由交易紀錄重建，非當時快照）";
      }
    }
    await db
      .insert(schema.mantraArchives)
      .values({
        era: closedEra,
        startDate,
        endDate,
        startingCash: pf.startingCash,
        openingTotal: pf.openingTotal,
        finalCash: pf.cash,
        finalPositionsValue: pf.positionsValue,
        finalTotalAssets: pf.totalAssets,
        positionsJson: JSON.stringify(archivePositions),
        note: `使用者於 ${today} 在模擬交易頁手動重新開局：本列為 era ${closedEra} 的封存結算（以重新開局當下即時行情結算），交易紀錄保留於 portfolio_trades（era ${closedEra}）、總值曲線保留於 sim_snapshots（${startDate} 至 ${endDate}）。${rebuiltNote}`,
      })
      .onConflictDoNothing();
  }
  // Step order (no-transaction fallback): archive insert → opening
  // snapshot → era flip → positions delete LAST.
  await upsertSimSnapshot(
    ctx,
    "mantra",
    today,
    STARTING_CASH,
    0,
    STARTING_CASH,
    closedEra + 1,
  );
  // Era-conditioned flip: only the restart that still sees the
  // closing era may flip it. Zero affected rows means a
  // concurrent restart already flipped — report 已重啟 and, in
  // particular, do NOT delete positions, which may already belong
  // to the new era.
  const flipped = await db
    .update(schema.portfolioState)
    .set({
      cash: STARTING_CASH,
      era: closedEra + 1,
      eraStartDate: today,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(schema.portfolioState.id, 1),
        eq(schema.portfolioState.era, closedEra),
      ),
    )
    .returning({ id: schema.portfolioState.id });
  if (flipped.length === 0) {
    return {
      ok: true,
      message: `口訣策略已重新開局（era ${closedEra} 已由另一個並行請求封存並開啟新帳本），本次未重複封存或跳代。`,
    };
  }
  await db.delete(schema.positions);
  return {
    ok: true,
    message: `口訣策略已重新開局：舊帳本（era ${closedEra}，${startDate} 開局）已封存，封存總值 NT$${Math.round(pf.totalAssets).toLocaleString("en-US")}；新帳本自 ${today} 以現金 NT$1,000,000、零持股開始，規則不變，其他帳戶不受影響。`,
  };
}

// Daily closes for the DMAC / Bollinger sim signals (execution
// prices always come from the TWSE MIS quotes). TWSE-first since
// 2026-12-12: reads through fetchTwYearBars (official STOCK_DAY
// for listed names, Yahoo only for TPEx names / exchange outage)
// instead of its own Yahoo 6mo fetch — callers filter to
// completed sessions (date < today), so the official post-close
// series is equivalent. A symbol with no series yields no rows:
// it must never abort the checkpoint run.
export async function twDailyCloses(
  symbol: string,
): Promise<Array<{ date: string; close: number }>> {
  try {
    const bars = await fetchTwYearBars(symbol);
    return bars
      .filter((b) => b.close > 0)
      .map((b) => ({ date: b.date, close: b.close }));
  } catch {
    return [];
  }
}

export function smaOf(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((s, v) => s + v, 0) / period;
}

export function channelModeLabel(s: ChannelDayState): string {
  if (s.rule === "vote5") {
    return `五 k 投票 ${s.votes}/5 票${s.target >= 1 ? "偏多" : "偏空"}（≥3 票偏多 1.5 倍、≤2 票偏空 0.5 倍）`;
  }
  if (s.mode === "upbreak") return "k=3 通道向上突破";
  if (s.mode === "downbreak") return "k=3 通道向下跌破";
  return s.target >= 1
    ? "k=3 通道內，S 最近一次往上重畫"
    : "k=3 通道內，S 最近一次往下重畫";
}

/** Latest STOCK_DAY close for a channel ETF on or before a date
 *  (valuation fallback; execution always uses the exact session). */
export async function latestStockDayClose(
  symbol: string,
  onOrBefore: string,
): Promise<{ date: string; close: number } | null> {
  const closes = await fetchStockDayCloses(
    symbol,
    monthsCovering(isoAddDays(onOrBefore, -62), onOrBefore),
  );
  let best: { date: string; close: number } | null = null;
  for (const [date, close] of closes) {
    if (date <= onOrBefore && (!best || date > best.date)) {
      best = { date, close };
    }
  }
  return best;
}

/** Signal locks for the account detail: total count, span and
 *  the most recent 30, newest first. Scoped to the current era
 *  so a restart does not carry the previous generation's locks
 *  into the new era's count / span / recent list. */
export async function loadChannelSignalLocks(
  ctx: Ctx,
  era: number,
): Promise<z.infer<typeof simChannelOut>["signalLocks"]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.simChannelSignalLocks)
    .where(
      and(
        eq(schema.simChannelSignalLocks.accountKey, CHANNEL_KEY),
        eq(schema.simChannelSignalLocks.era, era),
      ),
    )
    .orderBy(desc(schema.simChannelSignalLocks.date));
  const parseTriggers = (
    json: string,
  ): Array<{ condition: string; price: number; result: string }> => {
    try {
      const parsed = JSON.parse(json) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (
          t,
        ): t is { condition: string; price: number; result: string } =>
          typeof t === "object" &&
          t !== null &&
          typeof (t as { condition?: unknown }).condition === "string" &&
          typeof (t as { price?: unknown }).price === "number" &&
          typeof (t as { result?: unknown }).result === "string",
      );
    } catch {
      return [];
    }
  };
  return {
    count: rows.length,
    firstDate: rows[rows.length - 1]?.date ?? null,
    latestDate: rows[0]?.date ?? null,
    recent: rows.slice(0, 30).map((r) => ({
      date: r.date,
      direction: r.direction,
      rule: r.signalRule ?? "k3",
      votes: r.bullishVotes,
      targetMultiple: r.targetMultiple,
      lower: r.channelLower,
      mid: r.channelMid,
      upper: r.channelUpper,
      indexClose: r.indexClose,
      triggers: parseTriggers(r.triggersJson),
    })),
  };
}

export const channelTrackingResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  signal: z
    .object({
      date: z.string(),
      indexClose: z.number(),
      atr: z.number(),
      lower: z.number(),
      mid: z.number(),
      upper: z.number(),
      mode: z.string(),
      modeLabel: z.string(),
      rule: z.string(),
      votes: z.number(),
      voteTarget: z.number(),
      voteStartDate: z.string(),
      voters: z.array(
        z.object({
          k: z.number(),
          target: z.number(),
          lower: z.number(),
          mid: z.number(),
          upper: z.number(),
          mode: z.string(),
          tracking: z.string(),
          candidate: z.number(),
          candidateDate: z.string(),
        }),
      ),
      targetMultiple: z.number(),
      tracking: z.string(),
      candidate: z.number(),
      candidateDate: z.string(),
      triggers: z.array(
        z.object({
          condition: z.string(),
          price: z.number(),
          result: z.string(),
          // True when crossing this trigger flips the target
          // multiple (vs merely confirming the current one).
          flip: z.boolean(),
        }),
      ),
      lastSwitchDate: z.string().nullable(),
      appliedTarget: z.number().nullable(),
      pendingAdjustment: z.boolean(),
      // locked: latest completed session's signal. intraday-
      // estimate: a session is in progress, reference price is the
      // live quote. awaiting-close: past 13:30 on a weekday but
      // today's close is not in the index history yet.
      lockState: z.enum(["locked", "intraday-estimate", "awaiting-close"]),
      referencePrice: z.number(),
      referenceLabel: z.string(),
    })
    .nullable(),
  intraday: z
    .object({
      price: z.number(),
      tradeDate: z.string(),
      tradeTime: z.string(),
      fetchedAt: z.string(),
    })
    .nullable(),
  account: z
    .object({
      startDate: z.string(),
      era: z.number(),
      openingTotal: z.number(),
      cash: z.number(),
      positionsValue: z.number().nullable(),
      totalAssets: z.number().nullable(),
      pnl: z.number().nullable(),
      pnlPct: z.number().nullable(),
      actualMultiple: z.number().nullable(),
      staleSymbols: z.array(z.string()),
      positions: z.array(
        z.object({
          symbol: z.string(),
          name: z.string(),
          shares: z.number(),
          avgCost: z.number(),
          latestPrice: z.number().nullable(),
          marketValue: z.number().nullable(),
          unrealizedPnl: z.number().nullable(),
        }),
      ),
      entryDate: z.string().nullable(),
      entryTrades: z.array(
        z.object({
          date: z.string(),
          symbol: z.string(),
          name: z.string(),
          side: z.string(),
          shares: z.number(),
          price: z.number(),
        }),
      ),
      holdingSessions: z.number(),
      holdingCalendarDays: z.number(),
    })
    .nullable(),
  comparison: z
    .object({
      baseDate: z.string(),
      baseAmount: z.number(),
      strategyPnl: z.number().nullable(),
      strategyPnlPct: z.number().nullable(),
      buyHold: z
        .object({
          entryPrice: z.number(),
          shares: z.number(),
          commission: z.number(),
          cashLeft: z.number(),
          latestPrice: z.number(),
          latestDate: z.string(),
          value: z.number(),
          pnl: z.number(),
          pnlPct: z.number(),
        })
        .nullable(),
      buyHoldMissingReason: z.string().nullable(),
      diffPnl: z.number().nullable(),
    })
    .nullable(),
  segments: z.array(
    z.object({
      signalDate: z.string(),
      adjustDate: z.string().nullable(),
      targetMultiple: z.number(),
      rule: z.string(),
      votes: z.number(),
      entryIndexClose: z.number(),
      exitSignalDate: z.string().nullable(),
      exitIndexClose: z.number().nullable(),
      endIndexClose: z.number(),
      indexChangePct: z.number(),
      sessions: z.number(),
      open: z.boolean(),
      ledgerPnl: z.number().nullable(),
      ledgerPnlPct: z.number().nullable(),
      ledgerNote: z.string().nullable(),
      chartStartIndex: z.number(),
      chartEndIndex: z.number(),
    }),
  ),
  chart: z.object({
    dates: z.array(z.string()),
    closes: z.array(z.number()),
    upper: z.array(z.number()),
    mid: z.array(z.number()),
    lower: z.array(z.number()),
    markers: z.array(
      z.object({ index: z.number(), price: z.number(), to: z.number() }),
    ),
  }),
});

export type ChannelTrackingOut = z.infer<typeof channelTrackingResponse>;

export async function loadChannelTracking(ctx: Ctx): Promise<ChannelTrackingOut> {
  const emptyChart = {
    dates: [] as string[],
    closes: [] as number[],
    upper: [] as number[],
    mid: [] as number[],
    lower: [] as number[],
    markers: [] as Array<{ index: number; price: number; to: number }>,
  };
  const signal = await loadChannelSignal(ctx).catch(() => null);
  if (!signal) {
    return {
      ok: false,
      message:
        "加權指數歷史暫時無法取得（證交所 MI_5MINS_HIST），轉折通道訊號未計算，不以估算填補。",
      signal: null,
      intraday: null,
      account: null,
      comparison: null,
      segments: [],
      chart: emptyChart,
    };
  }
  const db = ctx.db<typeof schema>();
  try {
    await ensureSimSeed(ctx);
  } catch {
    // The signal still renders without the ledger below.
  }
  const accRows = await db
    .select()
    .from(schema.simAccounts)
    .where(eq(schema.simAccounts.key, CHANNEL_KEY))
    .limit(1)
    .catch(() => [] as SimAccountRow[]);
  const acc = accRows[0] ?? null;
  const state = acc
    ? await loadChannelStateRow(ctx, acc.era).catch(() => null)
    : null;
  const quotes = await latestQuoteBySymbol(ctx).catch(
    () => new Map<string, z.infer<typeof quoteOut>>(),
  );
  const now = taipeiNowParts();
  const latest = signal.latest;
  const t00 = quotes.get("t00");
  // Freshness gate: the intraday estimate only stands on a fresh
  // anchor quote. A stale t00 (failed refresh, lagging feed)
  // drops the estimate back to the locked close instead of
  // judging trigger crossings on an old price.
  const quoteHealth = await loadQuoteHealth(ctx, quotes).catch(() => null);
  const intraday =
    t00 &&
    t00.latest != null &&
    t00.tradeDate === now.today &&
    latest.date < now.today &&
    quoteHealth != null &&
    !quoteHealth.stale
      ? {
          price: t00.latest,
          tradeDate: t00.tradeDate,
          tradeTime: t00.tradeTime,
          fetchedAt: t00.fetchedAt,
        }
      : null;
  const lockState: "locked" | "intraday-estimate" | "awaiting-close" =
    latest.date === now.today
      ? "locked"
      : intraday && now.minutes < 13 * 60 + 30
        ? "intraday-estimate"
        : now.dow >= 1 && now.dow <= 5 && now.minutes >= 13 * 60 + 30
          ? "awaiting-close"
          : "locked";
  const referencePrice =
    lockState === "intraday-estimate" && intraday
      ? intraday.price
      : latest.close;
  const referenceLabel =
    lockState === "intraday-estimate" && intraday
      ? `盤中推估價（${intraday.tradeDate} ${intraday.tradeTime}，${t00?.sourceLabel ?? "證交所 MIS"}）`
      : quoteHealth?.stale &&
          now.dow >= 1 &&
          now.dow <= 5 &&
          now.minutes >= 9 * 60 &&
          now.minutes < 13 * 60 + 30 &&
          latest.date < now.today
        ? `${latest.date} 收盤（盤中報價過期，未推估：${quoteHealth.staleReason ?? "來源未更新"}）`
        : `${latest.date} 收盤`;

  // Account valuation, identical basis to getSimAccounts: 0050 at
  // the freshest MIS quote, 00631L at its latest STOCK_DAY close.
  let account: ChannelTrackingOut["account"] = null;
  let comparison: ChannelTrackingOut["comparison"] = null;
  let snapshots: Array<{ date: string; totalAssets: number }> = [];
  if (acc) {
    const freshestTradeDate = [...quotes.values()].reduce(
      (max, q) => (q.tradeDate > max ? q.tradeDate : max),
      "",
    );
    const etfClose = await latestStockDayClose("00631L", now.today).catch(
      () => null,
    );
    const posRows = (await simAccountPositions(ctx, acc.key)).filter(
      (p) => p.shares > 0,
    );
    const priceOf = (symbol: string): number | null => {
      if (symbol === "00631L") return etfClose?.close ?? null;
      const q = quotes.get(symbol);
      return q && q.tradeDate === freshestTradeDate ? q.latest : null;
    };
    const valuation = valueSimPositions(posRows, priceOf);
    const totalAssets = valuation.totalAssets(acc.cash);
    const pnl =
      totalAssets != null ? round2(totalAssets - acc.openingTotal) : null;
    const tradeRows = await db
      .select()
      .from(schema.simTrades)
      .where(
        and(
          eq(schema.simTrades.accountKey, acc.key),
          eq(schema.simTrades.era, acc.era),
        ),
      )
      .orderBy(asc(schema.simTrades.id));
    const entryDate = tradeRows[0]?.date ?? null;
    const snapRows = await db
      .select()
      .from(schema.simSnapshots)
      .where(
        and(
          eq(schema.simSnapshots.accountKey, acc.key),
          eq(schema.simSnapshots.era, acc.era),
        ),
      )
      .orderBy(asc(schema.simSnapshots.date));
    snapshots = snapRows.map((s) => ({
      date: s.date,
      totalAssets: s.totalAssets,
    }));
    account = {
      startDate: acc.startDate,
      era: acc.era,
      openingTotal: acc.openingTotal,
      cash: acc.cash,
      positionsValue: valuation.positionsValue,
      totalAssets,
      pnl,
      pnlPct:
        pnl != null && acc.openingTotal > 0
          ? Math.round((pnl / acc.openingTotal) * 10000) / 100
          : null,
      actualMultiple:
        totalAssets != null && totalAssets > 0
          ? Math.round(
              (((valuation.valued.find((p) => p.symbol === "0050")
                ?.marketValue ?? 0) +
                2 *
                  (valuation.valued.find((p) => p.symbol === "00631L")
                    ?.marketValue ?? 0)) /
                totalAssets) *
                1000,
            ) / 1000
          : null,
      staleSymbols: valuation.staleSymbols,
      positions: valuation.valued.map((p) => ({
        symbol: p.symbol,
        name: p.name,
        shares: p.shares,
        avgCost: p.avgCost,
        latestPrice: p.latestPrice,
        marketValue: p.marketValue,
        unrealizedPnl: p.unrealizedPnl,
      })),
      entryDate,
      entryTrades:
        entryDate == null
          ? []
          : tradeRows
              .filter((t) => t.date === entryDate)
              .map((t) => ({
                date: t.date,
                symbol: t.symbol,
                name: t.name,
                side: t.side,
                shares: t.shares,
                price: t.price,
              })),
      holdingSessions: signal.days.filter(
        (d) => d.date >= acc.startDate && d.date <= latest.date,
      ).length,
      holdingCalendarDays: Math.max(
        0,
        Math.round(
          (Date.parse(`${latest.date}T00:00:00Z`) -
            Date.parse(`${acc.startDate}T00:00:00Z`)) /
            86400000,
        ),
      ),
    };

    // Buy-and-hold 0050 on the same starting line: the account's
    // opening amount into 0050 at the opening session's STOCK_DAY
    // close, same commission model, valued at the same 0050 price
    // the ledger uses (STOCK_DAY latest close as fallback).
    const entryCloses = await fetchStockDayCloses(
      "0050",
      monthsCovering(acc.startDate, acc.startDate),
    ).catch(() => new Map<string, number>());
    const entryPrice = entryCloses.get(acc.startDate) ?? null;
    let latest0050 = priceOf("0050");
    let latest0050Date =
      latest0050 != null ? (quotes.get("0050")?.tradeDate ?? "") : "";
    if (latest0050 == null) {
      const fb = await latestStockDayClose("0050", now.today).catch(
        () => null,
      );
      if (fb) {
        latest0050 = fb.close;
        latest0050Date = fb.date;
      }
    }
    let buyHold: NonNullable<
      ChannelTrackingOut["comparison"]
    >["buyHold"] = null;
    let buyHoldMissingReason: string | null = null;
    if (entryPrice == null) {
      buyHoldMissingReason = `0050 於帳本開局日 ${acc.startDate} 的收盤價尚未取得（證交所 STOCK_DAY），買進持有對照暫缺，不以其他日期價格代替。`;
    } else if (latest0050 == null) {
      buyHoldMissingReason =
        "0050 最新價尚未取得，買進持有對照暫缺，不以成本價代替。";
    } else {
      const shares = maxAffordableShares(acc.openingTotal, entryPrice);
      const amount = shares * entryPrice;
      const commission = realCommission(amount, SIM_FEE_DISCOUNT);
      const cashLeft = round2(acc.openingTotal - amount - commission);
      const value = round2(cashLeft + shares * latest0050);
      const bhPnl = round2(value - acc.openingTotal);
      buyHold = {
        entryPrice,
        shares,
        commission,
        cashLeft,
        latestPrice: latest0050,
        latestDate: latest0050Date,
        value,
        pnl: bhPnl,
        pnlPct:
          acc.openingTotal > 0
            ? Math.round((bhPnl / acc.openingTotal) * 10000) / 100
            : 0,
      };
    }
    comparison = {
      baseDate: acc.startDate,
      baseAmount: acc.openingTotal,
      strategyPnl: pnl,
      strategyPnlPct: account.pnlPct,
      buyHold,
      buyHoldMissingReason,
      diffPnl:
        pnl != null && buyHold ? round2(pnl - buyHold.pnl) : null,
    };
  }

  // Chart window: the last ~3 years of signal days. Segments are the
  // switch-to-switch spans inside that window; earlier spans are not
  // listed (the signal window itself is ~4 years of index history).
  const chartDays = signal.days.slice(-750);
  const chartStartDate = chartDays[0]?.date ?? latest.date;
  const dayIndex = new Map(signal.days.map((d, i) => [d.date, i]));
  const chartIndex = new Map(chartDays.map((d, i) => [d.date, i]));
  const snapshotOnOrBefore = (
    date: string,
  ): { date: string; totalAssets: number } | null => {
    let best: { date: string; totalAssets: number } | null = null;
    for (const s of snapshots) {
      if (s.date <= date && (!best || s.date > best.date)) best = s;
    }
    return best;
  };
  const switchesInWindow = signal.switches.filter(
    (s) => s.date >= chartStartDate,
  );
  const segments: ChannelTrackingOut["segments"] = switchesInWindow.map(
    (sw, i) => {
      const exit = switchesInWindow[i + 1] ?? null;
      const entryIdx = dayIndex.get(sw.date) ?? 0;
      const exitIdx = exit
        ? (dayIndex.get(exit.date) ?? entryIdx)
        : signal.days.length - 1;
      const adjustDate = signal.days[entryIdx + 1]?.date ?? null;
      const exitAdjustDate = exit
        ? (signal.days[exitIdx + 1]?.date ?? null)
        : null;
      const endIndexClose = exit ? exit.close : latest.close;
      let ledgerPnl: number | null = null;
      let ledgerPnlPct: number | null = null;
      let ledgerNote: string | null = null;
      if (!acc || !account) {
        ledgerNote = "轉折通道帳本尚未建立，本段只有訊號紀錄。";
      } else if (
        exitAdjustDate != null &&
        exitAdjustDate <= acc.startDate
      ) {
        ledgerNote = `帳本 ${acc.startDate} 才開局，本段在開局前結束，只有訊號紀錄、無損益。`;
      } else {
        const startValue =
          adjustDate == null || adjustDate <= acc.startDate
            ? acc.openingTotal
            : (snapshotOnOrBefore(adjustDate)?.totalAssets ?? null);
        // Exit switch is the latest session: holdings are still
        // in this segment until the next close adjusts, so the
        // segment runs to the current ledger total.
        const endValue = exit
          ? exitAdjustDate == null
            ? account.totalAssets
            : (snapshotOnOrBefore(exitAdjustDate)?.totalAssets ?? null)
          : account.totalAssets;
        if (!exit && adjustDate == null) {
          // Switch signalled at the latest close, adjustment lands
          // next session: no ledger P&L belongs to this segment
          // yet (it still sits in the previous segment).
          ledgerNote =
            "訊號於最新收盤切換，次一交易日收盤才調整到位，本段損益自調整日起算。";
        } else if (startValue == null || endValue == null) {
          ledgerNote =
            account.totalAssets == null && !exit
              ? "帳本部分持股缺報價，總值未知，本段損益暫缺。"
              : "帳本快照不足（調整日附近無快照總值），本段損益暫缺，不以估算填補。";
        } else {
          ledgerPnl = round2(endValue - startValue);
          ledgerPnlPct =
            startValue > 0
              ? Math.round((ledgerPnl / startValue) * 10000) / 100
              : null;
          if (adjustDate != null && adjustDate < acc.startDate) {
            ledgerNote = `本段訊號早於帳本開局，損益只計開局（${acc.startDate}）之後。`;
          }
          if (exit && exitAdjustDate == null) {
            ledgerNote = `${ledgerNote ? `${ledgerNote}` : ""}出場訊號已出，次一交易日收盤調整，本段損益計至目前帳本總值。`;
          }
        }
      }
      return {
        signalDate: sw.date,
        adjustDate,
        targetMultiple: sw.to,
        rule: sw.rule,
        votes: sw.votes,
        entryIndexClose: sw.close,
        exitSignalDate: exit?.date ?? null,
        exitIndexClose: exit?.close ?? null,
        endIndexClose,
        indexChangePct:
          sw.close > 0
            ? Math.round(((endIndexClose - sw.close) / sw.close) * 10000) /
              100
            : 0,
        sessions: Math.max(0, exitIdx - entryIdx),
        open: exit == null,
        ledgerPnl,
        ledgerPnlPct,
        ledgerNote,
        chartStartIndex: chartIndex.get(sw.date) ?? 0,
        chartEndIndex: exit
          ? (chartIndex.get(exit.date) ?? chartDays.length - 1)
          : chartDays.length - 1,
      };
    },
  );

  return {
    ok: true,
    message: `轉折通道訊號（${latest.date} 收盤，${latest.rule === "vote5" ? `五 k 投票 ${latest.votes}/5 票` : "k=3"}）：目標 ${latest.target} 倍`,
    signal: {
      date: latest.date,
      indexClose: latest.close,
      atr: latest.atr,
      lower: latest.lower,
      mid: latest.mid,
      upper: latest.upper,
      mode: latest.mode,
      modeLabel: channelModeLabel(latest),
      rule: latest.rule,
      votes: latest.votes,
      voteTarget: latest.voteTarget,
      voteStartDate: CHANNEL_VOTE_START,
      voters: latest.voters,
      targetMultiple: latest.target,
      tracking: latest.tracking,
      candidate: latest.candidate,
      candidateDate: latest.candidateDate,
      triggers: channelTriggers(latest).map((t) => ({
        ...t,
        flip: t.result.includes("目標轉"),
      })),
      lastSwitchDate:
        signal.switches[signal.switches.length - 1]?.date ?? null,
      appliedTarget: state?.appliedTarget ?? null,
      pendingAdjustment:
        state?.appliedTarget != null &&
        state.appliedTarget !== latest.target,
      lockState,
      referencePrice,
      referenceLabel,
    },
    intraday,
    account,
    comparison,
    segments: [...segments].reverse(),
    chart: {
      dates: chartDays.map((d) => d.date),
      closes: chartDays.map((d) => d.close),
      upper: chartDays.map((d) => d.upper),
      mid: chartDays.map((d) => d.mid),
      lower: chartDays.map((d) => d.lower),
      markers: switchesInWindow.map((s) => ({
        index: chartIndex.get(s.date) ?? 0,
        price: s.close,
        to: s.to,
      })),
    },
  };
}
