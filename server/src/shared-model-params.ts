import {
  cachedDownload,
  fetchJson,
  parseNum,
  taipeiNowParts,
} from "./shared-market-runtime";
import { DIRECTION_DOWN_THRESHOLD, DIRECTION_UP_THRESHOLD } from "./shared/constants";
import {
  METHOD_KEYS,
  labels as methodNames,
  type MethodKey,
} from "./strategy-registry";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Index prediction model — OUR OWN transparent implementation.
//
// Framework (output format / call rules / lock times mirror the
// reference framework; the algorithm and weights below are ours and
// are disclosed on the page — they are NOT the reference site's
// unpublished model):
//   - Predicts ONLY the next session's TAIEX direction + up-probability.
//   - Call rule: probability >= 55 -> 偏漲 (up); <= 45 -> 偏跌 (down);
//     otherwise 持平 (flat).
//   - Flat outcome band: |actual change| <= 0.3% counts as flat (our
//     own rule, aligned with the mantra sideways band; the reference
//     site does not publish its tolerance).
//   - Base rate: up-day share of the prior 100 sessions.
//   - Adjustments (percentage points, capped):
//       5-day momentum:        +1.5 pp per +1% (cap +/-6)
//       close vs 20-day MA:    +1.0 pp per +1% (cap +/-5)
//       foreign + trust net:   +0.15 pp per NT$1bn (10億) (cap +/-5) [chips]
//       margin balance change: -1.0 pp per +50k lots (cap +/-3) [chips]
//       TX options P/C OI:     +(50 - ratio%) x 0.1 pp (cap +/-4)
//       TX futures night session: +3 pp per +1% night move vs the
//         day session's settlement (cap +/-4) [TAIFEX DailyMarketReportFut]
//       US majors overnight (S&P 500 / Nasdaq / Dow mean change):
//         +2 pp per +1% (cap +/-5) [Yahoo Finance]
//       KOSPI + Nikkei 225 latest change (mean): +1.5 pp per +1%
//         (cap +/-4) [Yahoo Finance]
//   - Retrained (weights re-checked) every 5 trading days by design.
// Backtest: the technical sub-model only (base rate + momentum + MA)
// replayed over the last 60 sessions — historical chips/PCR series
// are not available, and the page says so. Control groups, all scored
// with the same three-way rules: (A) always call up （固定猜漲）;
// (B) carry the previous session's direction （沿用前一日方向）;
// (C) fixed call from the prior 100-day up-ratio.
// ---------------------------------------------------------------------------

export const FLAT_BAND = 0.3;

export type IndexDay = {
  date: string;
  close: number;
  changePct: number;
  // Listed-market total trade value that day, NT$ 億 (FMTQIK 成交金額）.
  valueYi: number | null;
};

// fetchIndexHistory result cache + in-flight dedupe (architecture
// fix #3, 2026-12-10): the FMTQIK history used to be refetched in
// full (7 or 14 parallel month requests) by every preview / trial /
// lock call, and the preview caches were only consulted AFTER that
// fetch. The cache key embeds monthCount and the concrete month
// list (derived from the current Taipei year-month, so it rolls
// over automatically at a month boundary): 7-month and 14-month
// series have different lengths and must never share an entry, or
// 方法6's 120-session window would be silently truncated. TTL is
// INTL_CACHE_MS like the other market-data caches. Only a plausibly
// complete series is cached (>= 30 days, >= 130 for the 14-month
// pull); an empty or truncated result is never cached, so a
// transient TWSE failure retries on the next call instead of
// poisoning the cache. Cross-process sharing is NOT guaranteed —
// each action invocation may run in its own process (see the
// warmMarketData note), so this only dedupes within one process.
export const indexHistoryCache: { current: { key: string; at: number; days: IndexDay[] } | null } = { current: null };
export const indexHistoryInflight = new Map<string, Promise<IndexDay[]>>();

export async function fetchIndexHistoryUncached(
  months: string[],
): Promise<IndexDay[]> {
  const byDate = new Map<string, IndexDay>();
  // Stored month tables (2026-12-23 入庫）: a past FMTQIK month is
  // final and never downloads again; the current month rechecks at
  // most every 30 minutes. Only missing/new months fetch.
  const currentYm = taipeiNowParts().today.slice(0, 7).replace("-", "");
  const fetchMonth = async (dateParam: string) => {
    const ym = dateParam.slice(0, 6);
    try {
      const { value } = await cachedDownload(
        `fmtqik:${ym}`,
        "fmtqik",
        "證交所 FMTQIK",
        ym < currentYm ? null : 30 * 60 * 1000,
        async () =>
          (await fetchJson(
            `https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=${dateParam}&response=json`,
            15000,
          )) as { data?: string[][] },
      );
      return value;
    } catch {
      return null;
    }
  };
  const payloads = await Promise.all(months.map(fetchMonth));
  // One retry pass for failed months. A silently dropped month
  // truncates the series at that month's end (this is how the
  // 2026-11-30 preliminary method lock ended up computed from a
  // series ending 2026-10-30: the November table failed inside a
  // parallel burst and the truncation passed every downstream
  // freshness check, because they all compared against the same
  // truncated asOf). The lock-time gates in lockMethodPredictions /
  // lockPrediction are the hard guard; this retry makes the
  // truncation itself unlikely.
  for (let i = 0; i < months.length; i++) {
    if (payloads[i] == null) {
      const dateParam = months[i];
      if (dateParam) payloads[i] = await fetchMonth(dateParam);
    }
  }
  for (const data of payloads) {
    for (const row of data?.data ?? []) {
      const rawDate = row[0] ?? "";
      const close = parseNum(row[4]);
      const changePts = parseNum(row[5]);
      if (!rawDate || close == null || changePts == null) continue;
      const parts = rawDate.split("/");
      if (parts.length !== 3) continue;
      const iso = `${Number(parts[0]) + 1911}-${(parts[1] ?? "").padStart(2, "0")}-${(parts[2] ?? "").padStart(2, "0")}`;
      const prev = close - changePts;
      const changePct = prev > 0 ? Math.round((changePts / prev) * 10000) / 100 : 0;
      const valueRaw = parseNum(row[2]);
      byDate.set(iso, {
        date: iso,
        close,
        changePct,
        valueYi: valueRaw != null ? Math.round((valueRaw / 1e8) * 100) / 100 : null,
      });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function upRatio(days: IndexDay[]): number {
  if (days.length === 0) return 50;
  const ups = days.filter((d) => d.changePct > 0).length;
  return (ups / days.length) * 100;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** 方法1 technical sub-model weights — the defaults ARE the
 *  long-standing disclosed values; callers that run under the user's
 *  tuned parameters （方法1 panel) pass them in explicitly. Callers
 *  outside the prediction tracks (the sim-trading gp_model account,
 *  the daily report's sub-model line) pass nothing and keep the
 *  defaults, so their behavior never changes with the panel. */
export type TechSubParams = {
  baseWindow: number;
  momWeight: number;
  momCap: number;
  devWeight: number;
  devCap: number;
};

export const TECH_SUB_DEFAULTS: TechSubParams = {
  baseWindow: 100,
  momWeight: 1.5,
  momCap: 6,
  devWeight: 1.0,
  devCap: 5,
};

export function techProbability(
  history: IndexDay[],
  endIdx: number,
  p: TechSubParams = TECH_SUB_DEFAULTS,
): number {
  // Probability for the session AFTER history[endIdx], using only
  // data up to and including endIdx.
  const upto = history.slice(0, endIdx + 1);
  const last = upto[upto.length - 1];
  if (!last) return 50;
  const base = upRatio(upto.slice(-p.baseWindow));
  let adj = 0;
  if (upto.length >= 6) {
    const ref = upto[upto.length - 6];
    if (ref) {
      const mom5 = ((last.close - ref.close) / ref.close) * 100;
      adj += clamp(mom5 * p.momWeight, -p.momCap, p.momCap);
    }
  }
  if (upto.length >= 20) {
    const ma20 =
      upto.slice(-20).reduce((s, d) => s + d.close, 0) / 20;
    const dev = ((last.close - ma20) / ma20) * 100;
    adj += clamp(dev * p.devWeight, -p.devCap, p.devCap);
  }
  return clamp(base + adj, 5, 95);
}

export function callOf(probability: number): "up" | "down" | "flat" {
  return callOfP(probability, DIRECTION_UP_THRESHOLD, DIRECTION_DOWN_THRESHOLD);
}

/** Direction call under explicit up/down probability thresholds —
 *  the shared rule is >= upThreshold 偏漲， <= downThreshold 偏跌，
 *  otherwise 持平； the defaults (55 / 45) are the long-standing
 *  values every track used before per-method tuning existed. */
export function callOfP(
  probability: number,
  upThreshold: number,
  downThreshold: number,
): "up" | "down" | "flat" {
  if (probability >= upThreshold) return "up";
  if (probability <= downThreshold) return "down";
  return "flat";
}

export function outcomeClass(changePct: number): "up" | "down" | "flat" {
  if (changePct > FLAT_BAND) return "up";
  if (changePct < -FLAT_BAND) return "down";
  return "flat";
}

export type ParamDef = {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  decimals: number;
};

export const METHOD_PARAM_DEFS: Record<
  MethodKey,
  { label: string; note: string; defs: ParamDef[] }
> = {
  gp: {
    label: methodNames.gp,
    note: "可調的是能逐日回測的技術子模型（基準上漲比例天數、5 日動能與月線乖離的權重／上限）與方向門檻；籌碼、融資、選擇權、台指期夜盤與國際指數訊號沒有歷史序列可回測，權重維持固定並逐項公開於試算的訊號明細。",
    defs: [
      { key: "baseWindow", label: "基準天數（近 N 日上漲比例）", min: 40, max: 200, step: 5, def: 100, decimals: 0 },
      { key: "momWeight", label: "5 日動能權重（每 +1% 加幾點）", min: 0, max: 3, step: 0.1, def: 1.5, decimals: 1 },
      { key: "momCap", label: "動能調整上限（±百分點）", min: 2, max: 12, step: 0.5, def: 6, decimals: 1 },
      { key: "devWeight", label: "月線乖離權重（每 +1% 加幾點）", min: 0, max: 3, step: 0.1, def: 1, decimals: 1 },
      { key: "devCap", label: "乖離調整上限（±百分點）", min: 1, max: 10, step: 0.5, def: 5, decimals: 1 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: DIRECTION_UP_THRESHOLD, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: DIRECTION_DOWN_THRESHOLD, decimals: 0 },
    ],
  },
  mantra: {
    label: methodNames.mantra,
    note: "影響歷史回測的日線近似判定（大漲／大跌門檻、橫盤帶）；每日即時判斷依口訣原文與盤中情境，不受參數影響。參數變更後，回測快照要重新計算才會反映新參數。",
    defs: [
      { key: "bigMove", label: "大漲／大跌門檻（%）", min: 0.5, max: 2, step: 0.1, def: 1, decimals: 1 },
      { key: "flatBand", label: "橫盤／持平帶（±%）", min: 0.1, max: 0.6, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  tech: {
    label: methodNames.tech,
    note: "每淨票百分點與偏漲／偏跌門檻共同決定要幾票才出方向；RSI 與布林 %B 門檻決定該票怎麼投；國際票門檻是美股／日經／KOSPI 漲跌超過多少才算一票（KD、MACD、均線三票的規則沒有可調門檻）。",
    defs: [
      { key: "ppPerVote", label: "每淨票百分點", min: 2, max: 10, step: 0.5, def: 5, decimals: 1 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: DIRECTION_UP_THRESHOLD, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: DIRECTION_DOWN_THRESHOLD, decimals: 0 },
      { key: "rsiUp", label: "RSI 偏漲門檻（≥）", min: 50, max: 70, step: 1, def: 55, decimals: 0 },
      { key: "rsiDown", label: "RSI 偏跌門檻（≤）", min: 30, max: 50, step: 1, def: 45, decimals: 0 },
      { key: "bbThreshold", label: "布林 %B 門檻（>）", min: 0.3, max: 0.7, step: 0.05, def: 0.5, decimals: 2 },
      { key: "intlBand", label: "國際票門檻（±%）", min: 0.1, max: 1, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  arima: {
    label: methodNames.arima,
    note: "階數上限決定 AIC 在多大的 (p, q) 範圍內選階；配適視窗是估計時最多用多少筆收盤差分。配適視窗在 160 日滾動回測裡幾乎不 binding（回測視窗本身只有 160 日），因此不在自動優化的搜尋範圍，只影響即時配適與鎖定。",
    defs: [
      { key: "maxP", label: "AR 階數上限 p", min: 0, max: 4, step: 1, def: 2, decimals: 0 },
      { key: "maxQ", label: "MA 階數上限 q", min: 0, max: 4, step: 1, def: 2, decimals: 0 },
      { key: "fitWindow", label: "配適視窗（差分筆數）", min: 120, max: 400, step: 10, def: 250, decimals: 0 },
    ],
  },
  lstm: {
    label: methodNames.lstm,
    note: "序列視窗是每次鎖定時餵給 AI 的最近交易日數（收盤、漲跌、K、D、RSI、MACD 柱、MA5、MA20）。AI 預測無法回放歷史，自動優化不適用於本方法，僅支援手動調整。",
    defs: [
      { key: "windowDays", label: "序列視窗（交易日）", min: 15, max: 60, step: 1, def: 30, decimals: 0 },
    ],
  },
  weekly: {
    label: methodNames.weekly,
    note: "兩個窗口長度決定各用多少個交易日的週漲幅算期望值（短窗口自動保持小於長窗口）；持平帶寬決定期望值多接近 0 算持平，也用於本方法的驗收口徑。參數變更影響之後的鎖定與驗收，已驗收的紀錄不重算。",
    defs: [
      { key: "windowA", label: "短窗口（交易日）", min: 30, max: 120, step: 5, def: 60, decimals: 0 },
      { key: "windowB", label: "長窗口（交易日）", min: 60, max: 240, step: 5, def: 120, decimals: 0 },
      { key: "flatBand", label: "持平帶寬（±%）", min: 0.1, max: 1, step: 0.05, def: 0.3, decimals: 2 },
    ],
  },
  hht: {
    label: methodNames.hht,
    note: "分解窗口與 IMF 個數上限決定 EMD 怎麼拆解指數序列；機率映射幅度決定能量加權方向分數（−1~+1）換算成上漲機率的倍率；偏漲／偏跌門檻沿用全站共同規則。已鎖定的紀錄不因參數變更重算。",
    defs: [
      { key: "windowDays", label: "分解窗口（交易日）", min: 100, max: 250, step: 10, def: 160, decimals: 0 },
      { key: "maxImfs", label: "IMF 個數上限", min: 4, max: 8, step: 1, def: 6, decimals: 0 },
      { key: "probScale", label: "機率映射幅度（分數 ×N）", min: 10, max: 50, step: 5, def: 30, decimals: 0 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: DIRECTION_UP_THRESHOLD, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: DIRECTION_DOWN_THRESHOLD, decimals: 0 },
    ],
  },
  bbands: {
    label: methodNames.bbands,
    note: "與模擬交易的布林帶帳戶同一套規則（範本預設 20 日、2σ，母體標準差）：加權指數收盤下穿下軌視為超賣、預期反彈記偏漲；上穿上軌視為超買、預期拉回記偏跌；未穿越記持平（機率 50%）。穿越日的機率依收盤超出軌道的距離（以 σ 為單位）縮放。週期與倍數可在模擬帳戶與本方法各自調整，互不影響；已鎖定的紀錄不因參數變更重算。",
    defs: [
      { key: "period", label: "布林帶週期（交易日）", min: 10, max: 40, step: 1, def: 20, decimals: 0 },
      { key: "mult", label: "標準差倍數（σ）", min: 1, max: 3, step: 0.25, def: 2, decimals: 2 },
      { key: "upThreshold", label: "偏漲門檻（機率 ≥）", min: 51, max: 70, step: 1, def: DIRECTION_UP_THRESHOLD, decimals: 0 },
      { key: "downThreshold", label: "偏跌門檻（機率 ≤）", min: 30, max: 49, step: 1, def: DIRECTION_DOWN_THRESHOLD, decimals: 0 },
    ],
  },
};

export type MethodParams = Record<string, number>;

export function defaultMethodParams(method: MethodKey): MethodParams {
  const out: MethodParams = {};
  for (const d of METHOD_PARAM_DEFS[method].defs) out[d.key] = d.def;
  return out;
}

/** Clamp / snap an arbitrary stored or submitted parameter object to
 *  the method's declared ranges; unknown keys are dropped and
 *  missing keys fall back to the defaults. */
export function sanitizeMethodParams(method: MethodKey, raw: unknown): MethodParams {
  const out = defaultMethodParams(method);
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    for (const d of METHOD_PARAM_DEFS[method].defs) {
      const v = rec[d.key];
      if (typeof v === "number" && Number.isFinite(v)) {
        const clamped = clamp(v, d.min, d.max);
        const steps = Math.round((clamped - d.min) / d.step);
        out[d.key] = Math.round((d.min + steps * d.step) * 1000) / 1000;
      }
    }
  }
  if (method === "weekly") {
    const a = out.windowA ?? 60;
    const b = out.windowB ?? 120;
    if (a >= b) out.windowA = Math.max(30, b - 5);
  }
  return out;
}

export function paramsFingerprint(params: MethodParams): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k] ?? ""}`)
    .join(",");
}

export function parseParamsJson(text: string | null | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function loadMethodParams(
  ctx: Ctx,
): Promise<Record<MethodKey, MethodParams>> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.methodParams);
  const out = {} as Record<MethodKey, MethodParams>;
  for (const m of METHOD_KEYS) {
    const row = rows.find((r) => r.method === m);
    out[m] = sanitizeMethodParams(m, row ? parseParamsJson(row.params) : null);
  }
  return out;
}

export const methodParamDefOut = z.object({
  key: z.string(),
  label: z.string(),
  min: z.number(),
  max: z.number(),
  step: z.number(),
  def: z.number(),
  decimals: z.number(),
});

export const methodParamLogOut = z.object({
  id: z.number(),
  source: z.string(),
  note: z.string(),
  before: z.record(z.string(), z.number()),
  after: z.record(z.string(), z.number()),
  createdAt: z.string(),
});

export const signalOut = z.object({
  name: z.string(),
  value: z.string(),
  adjustment: z.number(),
  note: z.string(),
});

export const predictionPreviewResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  asOf: z.string().nullable(),
  probability: z.number().nullable(),
  direction: z.enum(["up", "down", "flat"]).nullable(),
  signals: z.array(signalOut),
  // Live market statistics from the same FMTQIK history (drives the
  // Today page's 成交值 / 週線 tiles — no fixed snapshot constants).
  marketStats: z
    .object({
      tradeValueYi: z.number().nullable(),
      weekChangePoints: z.number().nullable(),
      weekChangePct: z.number().nullable(),
      weekBaseDate: z.string().nullable(),
    })
    .nullable(),
  backtest: z
    .object({
      days: z.number(),
      threeWayHits: z.number(),
      threeWayRate: z.number().nullable(),
      binaryHits: z.number(),
      binaryTotal: z.number(),
      binaryRate: z.number().nullable(),
      controlPrevRate: z.number().nullable(),
      controlBaseRate: z.number().nullable(),
      controlUpRate: z.number().nullable(),
      last20: z.array(
        z.object({
          date: z.string(),
          outcome: z.enum(["right", "wrong", "unclear"]),
        }),
      ),
      wrongList: z.array(
        z.object({
          date: z.string(),
          probability: z.number(),
          actualChangePct: z.number(),
        }),
      ),
    })
    .nullable(),
});

export type PredictionPreview = z.infer<typeof predictionPreviewResponse>;

// ---------------------------------------------------------------------------
// International indices — US majors (S&P 500 / Nasdaq Composite /
// Dow Jones) as the overnight signal, plus KOSPI and Nikkei 225,
// which open before the TAIEX (08:00 Taipei) and serve as a same-day
// early reference. Index-level only (no single stocks), per the
// user's scope. Source: Yahoo Finance chart API (daily bars, 1y) —
// tested live 2026-11-30 (^GSPC returned 251 sessions through
// 2026-11-27). Session dates are derived in each exchange's own
// timezone. Used three ways, all disclosed on the page:
//   1. Reference: the Today page's 國際指數 card + the daily
//      report's market overview show each index's latest session.
//      The card also shows the Philadelphia Semiconductor Index
//      (費城半導體, ^SOX, added 2026-12-02 at the user's request,
//      Yahoo chart API tested live the same day) and the VIX
//      volatility index (^VIX, added 2026-12-16 at the user's
//      request, Yahoo chart API tested live the same day: latest
//      close 25.4; Cboe session judged in America/Chicago, 15:15 CT
//      close) — DISPLAY ONLY:
//      its def carries displayOnly, and every prediction / report
//      consumer below filters displayOnly indices out, so the US
//      averages stay the mean of the same three majors as before.
//   2. Prediction: computePredictionPreview adds two signals —
//      美股隔夜 (mean of the 3 US indices' latest change, +2 pp per
//      +1%, cap ±5) and 日韓早盤 (mean of KOSPI/Nikkei latest
//      change, +1.5 pp per +1%, cap ±4; at the 07:30 final lock the
//      "latest" Asia session is the previous day's close, at the
//      21:30 preliminary it is that day's close).
//   3. Correlation: each index's session change vs the TAIEX change
//      it precedes (US -> next TAIEX session; KOSPI/Nikkei -> the
//      same-date TAIEX session), Pearson r + same-direction share
//      over the available paired history (up to ~120 pairs).
// The LSTM lock prompt also receives the five prediction indices'
// latest changes as context (display-only 費城半導體 excluded).
// Nothing is stored; figures are computed live
// and cached 10 minutes in memory.
// Each index's latest bar also carries a session status for the
// card: prev_close (上一交易日收盤 — the latest bar predates today
// in the exchange's own timezone), intraday (盤中暫值 — the bar IS
// today's session and that market is still trading), or
// closed_today (當日收盤 — today's session, past the close). The
// status is display-only: prediction locks keep reading the latest
// bar exactly as before.
// ---------------------------------------------------------------------------

export type IntlIndexDef = {
  key: string;
  yahoo: string;
  name: string;
  tz: string;
  group: "us" | "asia";
  // Regular-session close, minutes after midnight in tz.
  closeMin: number;
  // Display-only indices (費城半導體 / VIX 恐慌指數) are fetched and shown on the
  // 國際指數 card (with their TAIEX correlation, like the others)
  // but are excluded from every prediction input and from the
  // daily report's stored snapshot: intlGroupLatest /
  // intlGroupMeanBefore filter them out, and the LSTM context and
  // buildDailyReport skip them explicitly.
  displayOnly?: boolean;
};

export const INTL_INDICES: IntlIndexDef[] = [
  { key: "spx", yahoo: "%5EGSPC", name: "S&P 500", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "ixic", yahoo: "%5EIXIC", name: "那斯達克綜合", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "dji", yahoo: "%5EDJI", name: "道瓊工業", tz: "America/New_York", group: "us", closeMin: 16 * 60 },
  { key: "sox", yahoo: "%5ESOX", name: "費城半導體", tz: "America/New_York", group: "us", closeMin: 16 * 60, displayOnly: true },
  // VIX: display-only like 費城半導體 — shown on the 國際指數 card
  // and read by the 開盤前預估 vote (getPreOpenEstimate), never
  // counted in any 方法1–8 average / signal / lock / report snapshot.
  { key: "vix", yahoo: "%5EVIX", name: "VIX 恐慌指數", tz: "America/Chicago", group: "us", closeMin: 15 * 60 + 15, displayOnly: true },
  { key: "kospi", yahoo: "%5EKS11", name: "韓國 KOSPI", tz: "Asia/Seoul", group: "asia", closeMin: 15 * 60 + 30 },
  { key: "nikkei", yahoo: "%5EN225", name: "日經 225", tz: "Asia/Tokyo", group: "asia", closeMin: 15 * 60 + 30 },
];

export type IntlIndexDay = { date: string; close: number; changePct: number };
export type IntlIndexData = { def: IntlIndexDef; days: IntlIndexDay[] };

export type IntlSessionStatus = "prev_close" | "intraday" | "closed_today";

// Current wall-clock date (YYYY-MM-DD) and minutes-after-midnight in
// an IANA timezone.
export function tzNowParts(tz: string): { date: string; minutes: number } {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const hm = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const [h = 0, m = 0] = hm.split(":").map(Number);
  return { date, minutes: h * 60 + m };
}
