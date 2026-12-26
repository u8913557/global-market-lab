import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  eq,
} from "drizzle-orm";
import {
  NAME_BY_SYMBOL,
  brokerAccountLabel,
  personalAccountBases,
  round2,
} from "./shared-market-runtime";
import {
  adjustPosition,
} from "./real-holdings-logic";
import {
  type UsYearBar,
} from "./shared-international";
import {
  clamp,
} from "./shared-model-params";

// ---------------------------------------------------------------------------
// 到價提醒 + AI 五因子跡象 + 每日 AI 綜合研判 + 自我檢討預測帳本
// (added 2026-12-15, user request: 補齊提示詞功能 2–7 into 我的台股；
// cost basis unchanged — broker 持有成本 already includes fees).
//
// 1. 到價提醒：price_alerts levels per watchlist symbol. Default
// four levels for holdings are cost-relative (-10% 警戒 / -20%
// 風險 / 漲回成本 / +15% 獲利檢視） and track the current adjusted
// average cost (both accounts combined); watchlist names without
// a cost get the same four levels vs a captured reference price;
// custom absolute levels are user-entered. checkPriceAlerts runs
// every 15 minutes on schedule, gates itself to weekday market
// hours, refreshes TWSE MIS quotes, and fires each crossing once
// (armed -> triggered latch, silent re-arm after a 0.5% recovery
// past the level) with a proactive notification dispatched to
// the user's agent (self-hosted: dispatchAgentNotification is a
// no-op, events stay visible with notified = 0). Trigger history is
// append-only in price_alert_events.
//
// 2. AI 買賣點跡象：five disclosed factors per watchlist stock —
// 趨勢動能 / 估值基本面 / 市場狀態 / 波動風險 / 新聞情境 — computed
// deterministically from the same verified inputs as the factor
// screener (computeFactorBundle: STOCK_DAY bars, BWIBBU, MOPS
// sentiment), plus stored monthly revenue, the TAIEX regime,
// overnight US/SOX and TX night futures. A factor with no real
// input is null and shown as 資料不足； the composite renormalizes
// over the available factors and the confidence is cut by the
// missing weight — nothing is estimated to fill a gap. Support /
// resistance come from real swing highs/lows in the stored daily
// bars; the stop reference and invalidation condition are stated
// per stock. 跡象 is an observation label, never a buy/sell call.
//
// 3. 每日 AI 綜合研判：盤前 (08:00) / 盤後 (15:00) / 週五準確率週報
// (15:30) judgments stored in ai_daily_judgments and proactively
// relayed to the user on schedule. Market tiles cover 加權 /
// 櫃買 / 美股三大指數 / 費半 / 美元兌台幣 / 台指期夜盤， each with
// its data date and source; news is the MOPS major-announcement
// feed for watchlist names; per-stock 跡象 + 今日觀察價位 ride
// along. The AI summary is an inference rewrite of deterministic
// facts, number-checked server-side; on failure the fact draft
// is stored with ai_ok = 0.
//
// 4. 自我檢討：the 盤前 run writes every stock's prediction into
// ai_prediction_ledger before the open (direction, expected
// range, key levels, factor scores, confidence, invalidation —
// insert-once, never updated). 盤後 grading scores direction
// (hit requires |move| > 0.3%), range hit, and T+1 / T+5
// follow-through in ai_prediction_grades. Rolling hit rates and
// confidence calibration are computed from the graded book;
// systematic bias raises an adjustment proposal that applies
// only after the user approves it (ai_model_state version bump).
//
// Everything here is 非投資建議：跡象與研判 are observations over
// disclosed data, alerts are price notifications, and no order is
// ever placed. The broker-API block in the UI is a placeholder —
// no connection, no credentials, read-only by design if ever built.
// ---------------------------------------------------------------------------

export const AI_FACTOR_KEYS = [
"trend",
"valuation",
"market",
"volatility",
"news",
] as const;
export type AiFactorKey = (typeof AI_FACTOR_KEYS)[number];

export const AI_FACTOR_LABEL: Record<AiFactorKey, string> = {
trend: "趨勢動能",
valuation: "估值基本面",
market: "市場狀態",
volatility: "波動風險",
news: "新聞情境",
};

const AI_DEFAULT_WEIGHTS: Record<AiFactorKey, number> = {
trend: 30,
valuation: 25,
market: 15,
volatility: 15,
news: 15,
};

export type AiModelState = {
version: number;
weights: Record<AiFactorKey, number>;
upThreshold: number;
downThreshold: number;
rangeK: number;
confidenceCap: number;
alertsSeeded: boolean;
judgmentNotify: boolean;
};

export async function loadAiModelState(ctx: Ctx): Promise<AiModelState> {
const db = ctx.db<typeof schema>();
const rows = await db
.select()
.from(schema.aiModelState)
.where(eq(schema.aiModelState.id, 1))
.limit(1);
let row = rows[0];
if (!row) {
// Proactive notification is the user's standing instruction
// (2026-12-15: AI 自己運作主動通知）, so judgmentNotify starts on.
const inserted = await db
.insert(schema.aiModelState)
.values({
id: 1,
version: 1,
weightsJson: JSON.stringify(AI_DEFAULT_WEIGHTS),
judgmentNotify: 1,
})
.onConflictDoNothing()
.returning();
row = inserted[0];
if (!row) {
const reread = await db
.select()
.from(schema.aiModelState)
.where(eq(schema.aiModelState.id, 1))
.limit(1);
row = reread[0];
}
}
let weights = {...AI_DEFAULT_WEIGHTS};
if (row) {
try {
const parsed = JSON.parse(row.weightsJson) as Partial<
Record<AiFactorKey, number>
>;
for (const k of AI_FACTOR_KEYS) {
const v = parsed[k];
if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
weights[k] = v;
}
}
} catch {
weights = {...AI_DEFAULT_WEIGHTS};
}
}
return {
version: row?.version?? 1,
weights,
upThreshold: row?.upThreshold?? 58,
downThreshold: row?.downThreshold?? 42,
rangeK: row?.rangeK?? 1,
confidenceCap: row?.confidenceCap?? 85,
alertsSeeded: (row?.alertsSeeded?? 0) === 1,
judgmentNotify: (row?.judgmentNotify?? 1) === 1,
};
}

export const aiModelStateOut = z.object({
version: z.number(),
weights: z.object({
trend: z.number(),
valuation: z.number(),
market: z.number(),
volatility: z.number(),
news: z.number(),
}),
upThreshold: z.number(),
downThreshold: z.number(),
rangeK: z.number(),
confidenceCap: z.number(),
judgmentNotify: z.boolean(),
});

export function aiModelStateToOut(s: AiModelState): z.infer<typeof aiModelStateOut> {
return {
version: s.version,
weights: s.weights,
upThreshold: s.upThreshold,
downThreshold: s.downThreshold,
rangeK: s.rangeK,
confidenceCap: s.confidenceCap,
judgmentNotify: s.judgmentNotify,
};
}

// Combined real positions across both broker accounts (base
// screenshot positions + manual real_trades, the shared
// adjustPosition rule). Cost keeps the existing design: the broker
// 持有成本 already includes fees; nothing here re-derives it.
export type CombinedPosition = {
symbol: string;
name: string;
shares: number;
avgCost: number;
accounts: string[];
};

export async function loadCombinedPositions(
ctx: Ctx,
): Promise<Map<string, CombinedPosition>> {
const db = ctx.db<typeof schema>();
const tradeRows = await db.select().from(schema.realTrades);
const accountBases = personalAccountBases(ctx);
const out = new Map<string, CombinedPosition>();
for (const { account, base} of accountBases) {
const symbols = new Set<string>([
...Object.keys(base),
...tradeRows
.filter((t) => brokerAccountLabel(t.account) === account)
.map((t) => t.symbol),
]);
for (const sym of symbols) {
const adj = adjustPosition(
base[sym]?? { shares: 0, avgCost: 0},
tradeRows.filter(
(t) =>
brokerAccountLabel(t.account) === account &&
t.symbol === sym &&
t.id > ctx.personal.checkpointThrough(account, sym),
),
);
if (adj.shares <= 0) continue;
const cur = out.get(sym);
if (!cur) {
out.set(sym, {
symbol: sym,
name: NAME_BY_SYMBOL.get(sym)?? sym,
shares: adj.shares,
avgCost: adj.avgCost,
accounts: [account],
});
} else {
const totalShares = cur.shares + adj.shares;
cur.avgCost =
totalShares > 0
? (cur.shares * cur.avgCost + adj.shares * adj.avgCost) /
totalShares
: 0;
cur.shares = totalShares;
cur.accounts.push(account);
}
}
}
return out;
}

// ---------------------------------------------------------------------------
// AI 五因子跡象
// ---------------------------------------------------------------------------

const aiFactorOut = z.object({
  key: z.enum(["trend", "valuation", "market", "volatility", "news"]),
  label: z.string(),
  score: z.number().nullable(),
  weight: z.number(),
  evidence: z.array(z.string()),
  source: z.string(),
});

export const aiSignalRowOut = z.object({
  symbol: z.string(),
  name: z.string(),
  isHolding: z.boolean(),
  shares: z.number(),
  avgCost: z.number().nullable(),
  price: z.number().nullable(),
  priceDate: z.string().nullable(),
  changePct: z.number().nullable(),
  composite: z.number().nullable(),
  direction: z.enum(["up", "down", "flat", "insufficient"]),
  confidence: z.number().nullable(),
  factors: z.array(aiFactorOut),
  support: z.number().nullable(),
  resistance: z.number().nullable(),
  stopRef: z.number().nullable(),
  expectedLow: z.number().nullable(),
  expectedHigh: z.number().nullable(),
  invalidation: z.string(),
  missing: z.array(z.string()),
});

export const aiSignalsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string(),
  generatedAt: z.string(),
  model: aiModelStateOut,
  marketScore: z.number().nullable(),
  marketEvidence: z.array(z.string()),
  rows: z.array(aiSignalRowOut),
  sources: z.array(z.string()),
});

export type AiSignalRow = z.infer<typeof aiSignalRowOut>;
export type AiSignalsOut = z.infer<typeof aiSignalsResponse>;

export function aiFmtPct(v: number | null, digits = 1): string {
  if (v == null) return "資料不足";
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function aiFmtNum(v: number | null, digits = 2): string {
  if (v == null) return "資料不足";
  return v.toFixed(digits);
}

export function aiSwingLevels(
  bars: UsYearBar[],
  price: number | null,
): { support: number | null; resistance: number | null } {
  if (price == null || bars.length < 10) {
    return { support: null, resistance: null };
  }
  const window = bars.slice(-60);
  const swingLows: number[] = [];
  const swingHighs: number[] = [];
  for (let i = 2; i < window.length - 2; i++) {
    const b = window[i];
    if (!b) continue;
    const lows = [window[i - 2], window[i - 1], window[i + 1], window[i + 2]]
      .map((x) => x?.low ?? Number.POSITIVE_INFINITY);
    const highs = [window[i - 2], window[i - 1], window[i + 1], window[i + 2]]
      .map((x) => x?.high ?? 0);
    if (lows.every((l) => b.low <= l)) swingLows.push(b.low);
    if (highs.every((h) => b.high >= h)) swingHighs.push(b.high);
  }
  const below = swingLows.filter((l) => l < price).sort((a, b) => b - a);
  const above = swingHighs.filter((h) => h > price).sort((a, b) => a - b);
  let support = below[0] ?? null;
  let resistance = above[0] ?? null;
  if (support == null) {
    const lows20 = window.slice(-20).map((b) => b.low).filter((l) => l < price);
    support = lows20.length > 0 ? Math.min(...lows20) : null;
  }
  if (resistance == null) {
    const highs20 = window
      .slice(-20)
      .map((b) => b.high)
      .filter((h) => h > price);
    resistance = highs20.length > 0 ? Math.max(...highs20) : null;
  }
  return {
    support: support != null ? round2(support) : null,
    resistance: resistance != null ? round2(resistance) : null,
  };
}

export const aiSignalsCache: { current: { key: string; at: number; value: AiSignalsOut } | null } = { current: null };

// --- 台指期作戰室 (added 2026-12-16, user request: 即時面板＋三維
// 多空評分＋綜合方向評分；第 2 批同日追加關鍵價位雷達＋今日
// 操作劇本＋最終交易策略） ---
// Read-only aggregation over signals the Space already computes —
// no new indicator is invented here, only a disclosed mapping of
// existing signals onto a signed -100..+100 scale per dimension:
//   技術面 (40%): 方法1技術子模型機率、方法3技術指標投票、方法4
//     ARIMAX、方法5 LSTM 最新鎖定、方法6週期望值、方法7 HHT、
//     方法8布林帶（皆為即時試算或最新鎖定的上漲機率/期望值）、
//     道氏主要趨勢、轉折通道目標倍數方向。
//   籌碼面 (35%): 三大法人拆分（證交所 BFI82U 外資/投信/自營商）
//     ＋方法1的籌碼子訊號（融資增減、選擇權 P/C 比、台指期夜盤，
//     沿用方法1公開的調整點數與上限換算）。
//   消息面 (25%): AI研判五因子「新聞情境」觀察名單平均分＋最新
//     每日研判當下的跡象方向分布。
// 方法2口訣是盤中情境文字、沒有單一盤前方向（與八法共識同一
// 理由），不納入評分，頁面明示。每維分數 = Σ(權重×訊號分數)÷
// Σ(有資料訊號權重)；方向以 ±10 為中性帶，顯示強度 = |分數|
// (0–100)；信心度 = 同向訊號權重占比 × 資料覆蓋率。綜合 =
// 0.4×技術 + 0.35×籌碼 + 0.25×消息（某維無資料時以其餘維度
// 權重重新正規化並明示）；五檔門檻 ±20/±60。台指期面板沿用
// 夜盤報告同一來源（期交所 DailyMarketReportFut 一般/盤後列），
// 是「最後完成時段」的行情而非逐筆即時；期交所抓不到時明示
// 缺因，並附 Yahoo 加權指數參考值（標明非台指期，不冒充）。
// 第 1 批為觀察彙整；第 2 批劇本/策略依使用者 2026-12-16
// 拿掉不給買賣建議規則後，直接給買賣方向、價位與口數，
// 並標示買賣最終由使用者決定、新判斷先回放驗證未過門檻
// 不上線（見下方第 2 批 helpers）。

export type WarSignal = {
  label: string;
  weight: number;
  // Signed -100 (strongly bearish) .. +100 (strongly bullish);
  // null = 資料不足， excluded from the dimension score.
  score: number | null;
  value: string;
  source: string;
  date: string | null;
};

const warSignalOut = z.object({
  label: z.string(),
  weight: z.number(),
  score: z.number().nullable(),
  value: z.string(),
  source: z.string(),
  date: z.string().nullable(),
});

export const warDimensionOut = z.object({
  key: z.enum(["tech", "chips", "news"]),
  label: z.string(),
  weightPct: z.number(),
  // Signed dimension score -100..+100; null when no signal has data.
  score: z.number().nullable(),
  // Display strength 0-100 = |score|.
  strength: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  confidence: z.number().nullable(),
  coveragePct: z.number(),
  signals: z.array(warSignalOut),
});

export type WarDimension = z.infer<typeof warDimensionOut>;

export function warDimension(
  key: WarDimension["key"],
  label: string,
  weightPct: number,
  signals: WarSignal[],
): WarDimension {
  const totalWeight = signals.reduce((s, x) => s + x.weight, 0);
  const avail = signals.filter(
    (x): x is WarSignal & { score: number } => x.score != null,
  );
  const availWeight = avail.reduce((s, x) => s + x.weight, 0);
  const coveragePct =
    totalWeight > 0 ? Math.round((availWeight / totalWeight) * 100) : 0;
  if (avail.length === 0 || availWeight === 0) {
    return {
      key,
      label,
      weightPct,
      score: null,
      strength: null,
      direction: null,
      confidence: null,
      coveragePct,
      signals,
    };
  }
  const raw =
    avail.reduce((s, x) => s + x.weight * x.score, 0) / availWeight;
  const score = Math.round(raw * 10) / 10;
  const direction: "up" | "down" | "flat" =
    score >= 10 ? "up" : score <= -10 ? "down" : "flat";
  const agreeWeight = avail
    .filter((x) =>
      direction === "flat"
        ? Math.abs(x.score) < 10
        : direction === "up"
          ? x.score > 0
          : x.score < 0,
    )
    .reduce((s, x) => s + x.weight, 0);
  const agreement = availWeight > 0 ? agreeWeight / availWeight : 0;
  const confidence = Math.round(agreement * (coveragePct / 100) * 100);
  return {
    key,
    label,
    weightPct,
    score,
    strength: Math.round(Math.abs(score)),
    direction,
    confidence,
    coveragePct,
    signals,
  };
}

// Up-probability (0-100) -> signed score. 55% -> +10, 75% -> +50.
export function warProbScore(probability: number): number {
  return Math.round(clamp(2 * probability - 100, -100, 100) * 10) / 10;
}

export const warSessionOut = z.object({
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  last: z.number().nullable(),
  volume: z.number().nullable(),
  settle: z.number().nullable(),
  // Change vs the stated base (day: prior settlement per TAIFEX
  // Change field; night: the previous trading day's day-session
  // settlement — the base in force when the night session opened,
  // never the same report's day settlement).
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  changeBase: z.string(),
});

export const warLevelOut = z.object({
  key: z.string(),
  label: z.string(),
  // 加權指數點位 (all radar levels are index points; txPrice is the
  // same level shifted by the labelled TX basis for order entry).
  price: z.number(),
  txPrice: z.number().nullable(),
  date: z.string().nullable(),
  source: z.string(),
  kind: z.enum(["pivot", "dow", "channel", "ma", "session"]),
  distancePoints: z.number(),
  distancePct: z.number(),
  // Where the level sits vs the reference price.
  position: z.enum(["above", "below", "at"]),
});
