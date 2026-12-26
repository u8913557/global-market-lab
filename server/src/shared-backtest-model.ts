import {
  type IndexOhlcDay,
} from "./shared-prediction-engine";
import {
  NAME_BY_SYMBOL,
  dlGet,
  dlIsFresh,
  dlPut,
  fetchJson,
  parseNum,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  type Ctx,
} from "./runtime";
import * as schema from "./schema";
import {
  and,
  asc,
  eq,
  gte,
  lte,
  sql,
} from "drizzle-orm";
import {
  type FocusBar,
} from "./shared-focus-market";
import {
  type DividendRecord,
  type TickKind,
} from "./engine";
import {
  labels as methodNames,
} from "./strategy-registry";

// --- Index OHLC by month, cached ------------------------------------------

function parseIndexMonth(payload: { data?: string[][] } | null): IndexOhlcDay[] {
  const days: IndexOhlcDay[] = [];
  for (const row of payload?.data ?? []) {
    const rawDate = (row[0] ?? "").trim();
    const open = parseNum(row[1]);
    const high = parseNum(row[2]);
    const low = parseNum(row[3]);
    const close = parseNum(row[4]);
    if (!rawDate || open == null || high == null || low == null || close == null) {
      continue;
    }
    const parts = rawDate.split("/");
    if (parts.length !== 3) continue;
    const iso = `${Number(parts[0]) + 1911}-${(parts[1] ?? "").padStart(2, "0")}-${(parts[2] ?? "").padStart(2, "0")}`;
    days.push({ date: iso, open, high, low, close });
  }
  return days;
}

// The durable cache is the index_history table: a past month with
// rows present is complete and never refetched; fetched months are
// written per batch, so even a first full-history fill that runs
// long leaves its progress stored and the next call resumes where
// it stopped. The current month is refreshed on use (its table
// gains sessions as the month progresses).

export async function fetchIndexOhlcWindow(
  ctx: Ctx,
  fromIso: string,
  toIso: string,
): Promise<IndexOhlcDay[]> {
  const db = ctx.db<typeof schema>();
  const params: string[] = [];
  const paramYm = new Map<string, string>();
  {
    // The exchange's floor is 1999-01; a warmup start before that
    // clamps to the floor instead of ending the scan.
    const startYm =
      fromIso.slice(0, 7) < "1999-01" ? "1999-01" : fromIso.slice(0, 7);
    const cursor = new Date(`${startYm}-01T00:00:00`);
    const endYm = toIso.slice(0, 7);
    while (true) {
      const ym = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
      if (ym > endYm) break;
      const param = `${cursor.getFullYear()}${String(cursor.getMonth() + 1).padStart(2, "0")}01`;
      params.push(param);
      paramYm.set(param, ym);
      cursor.setMonth(cursor.getMonth() + 1);
    }
  }
  const currentYm = taipeiNowParts().today.slice(0, 7);
  const rangeStart = `${paramYm.get(params[0] ?? "") ?? fromIso.slice(0, 7)}-01`;

  const presentMonths = new Set<string>();
  const presentCounts = new Map<string, number>();
  const stored = await db
    .select({ date: schema.indexHistory.date })
    .from(schema.indexHistory)
    .where(
      and(
        gte(schema.indexHistory.date, rangeStart),
        lte(schema.indexHistory.date, toIso),
      ),
    );
  for (const r of stored) {
    const ym = r.date.slice(0, 7);
    presentMonths.add(ym);
    presentCounts.set(ym, (presentCounts.get(ym) ?? 0) + 1);
  }

  const fetchAndStore = async (param: string): Promise<void> => {
    const ym = paramYm.get(param) ?? "";
    try {
      const payload = (await fetchJson(
        `https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST?date=${param}&response=json`,
        15000,
      )) as { data?: string[][] };
      const days = parseIndexMonth(payload);
      if (days.length === 0) return;
      // Upsert per row instead of deleting the current month first:
      // if this write fails partway, the rows already stored stay
      // intact rather than the whole month being lost until the
      // next successful fetch.
      await db
        .insert(schema.indexHistory)
        .values(
          days.map((d) => ({
            date: d.date,
            open: d.open,
            high: d.high,
            low: d.low,
            close: d.close,
          })),
        )
        .onConflictDoUpdate({
          target: schema.indexHistory.date,
          set: {
            open: sql`excluded.open`,
            high: sql`excluded.high`,
            low: sql`excluded.low`,
            close: sql`excluded.close`,
          },
        });
      presentMonths.add(ym);
      presentCounts.set(ym, Math.max(presentCounts.get(ym) ?? 0, days.length));
      // Final/throttle marker (2026-12-23 入庫）: a past month is
      // final once fetched; the current month rechecks at most
      // every 30 minutes instead of on every backtest/read.
      await dlPut(
        `index-ohlc:${ym}`,
        "index_history",
        { sessions: days.length },
        "證交所 MI_5MINS_HIST",
        days[days.length - 1]?.date ?? null,
        ym < currentYm ? null : 30 * 60 * 1000,
      );
    } catch {
      // A missed month just shortens the history; the response
      // reports the actual data range, never a padded one.
    }
  };

  const missing: string[] = [];
  for (const p of params) {
    const ym = paramYm.get(p) ?? "";
    if (!presentMonths.has(ym)) {
      missing.push(p);
      continue;
    }
    if (ym === currentYm) {
      const marker = await dlGet(`index-ohlc:${ym}`);
      if (!dlIsFresh(marker)) missing.push(p);
      continue;
    }
    // Past month with suspiciously few sessions and no final
    // marker: refetch once to prove completeness, then final.
    if ((presentCounts.get(ym) ?? 0) < 10) {
      const marker = await dlGet(`index-ohlc:${ym}`);
      if (!marker || marker.expiresAt != null) missing.push(p);
    }
  }
  const BATCH = 8;
  for (let i = 0; i < missing.length; i += BATCH) {
    await Promise.all(missing.slice(i, i + BATCH).map(fetchAndStore));
  }
  // Retry pass in gentle batches of 3 for months the parallel burst
  // missed (usually the TWSE WAF block page), same as the mantra
  // backtest's fetcher.
  const stillMissing = params.filter((p) => {
    const ym = paramYm.get(p) ?? "";
    return ym !== currentYm && !presentMonths.has(ym);
  });
  const RETRY_BATCH = 3;
  for (let i = 0; i < stillMissing.length; i += RETRY_BATCH) {
    await Promise.all(stillMissing.slice(i, i + RETRY_BATCH).map(fetchAndStore));
  }

  const rows = await db
    .select()
    .from(schema.indexHistory)
    .where(
      and(
        gte(schema.indexHistory.date, fromIso),
        lte(schema.indexHistory.date, toIso),
      ),
    )
    .orderBy(asc(schema.indexHistory.date));
  return rows.map((r) => ({
    date: r.date,
    open: r.open,
    high: r.high,
    low: r.low,
    close: r.close,
  }));
}

// --- OTC per-stock OHLC bars (~66 sessions) --------------------------------

export const otcStrategyBarsCache = new Map<
  string,
  { at: number; bars: FocusBar[] }
>();

// --- Trading rules: tick kind, corporate actions, price adjustment ---
//
// The zipline-style market-rules layer over the existing pipelines:
//   - Tick kind: codes starting with "00" are ETFs (beneficiary
//     certificates, two tick bands); everything else is a stock
//     (six bands). The TAIEX index itself has no tick / limit rules.
//   - Corporate actions live in the corporate_actions table, synced
//     by ensureCorporateActions: seeded splits (0050 1-for-4 from
//     2025-06-18, 00631L 1-for-22 from 2026-03-31, the
//     user-confirmed 00662 1-for-5 from 2026-11-17) plus one
//     cash-dividend row per calendar ex-dividend record that
//     carries an amount (the same records loadDividendRecords
//     reads). The proposed 006208 1-for-7 split is deliberately
//     absent — it is not effective yet (beneficiaries' meeting
//     2026-12-18).
//   - Adjustment: sessions before an action's date are restated —
//     splits divide OHLC by the ratio, cash dividends subtract the
//     per-share amount. Backtests default to adjusted prices;
//     callers can ask for raw prices instead. The dividend
//     strategy adjusts splits only (it models cash dividends
//     explicitly, so subtracting them too would double-count).

export function tickKindOf(symbol: string): TickKind | null {
  if (symbol === "t00") return null;
  return symbol.startsWith("00") ? "etf" : "stock";
}

export type CorpActionRow = {
  symbol: string;
  actionDate: string;
  kind: string;
  ratio: number | null;
  cashAmount: number | null;
  source: string;
  note: string | null;
};

let corporateActionsSyncedAt = 0;

export async function ensureCorporateActions(ctx: Ctx): Promise<void> {
  // Sync at most once per 30 minutes per server process; the
  // underlying sources (one seed row + the calendar table) change
  // rarely, and every strategy action calls this first. The
  // timestamp is stamped up front to keep concurrent callers out,
  // but RESET on failure so a transient error retries on the next
  // call instead of leaving the table empty for the whole window
  // (the 2026-11-30 inspection found the table at 0 rows while the
  // adjuster reads it as its only source).
  if (Date.now() - corporateActionsSyncedAt < 30 * 60 * 1000) return;
  corporateActionsSyncedAt = Date.now();
  try {
    await syncCorporateActions(ctx);
  } catch {
    corporateActionsSyncedAt = 0;
  }
}

async function syncCorporateActions(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db
    .select({
      symbol: schema.corporateActions.symbol,
      actionDate: schema.corporateActions.actionDate,
      kind: schema.corporateActions.kind,
    })
    .from(schema.corporateActions);
  const have = new Set(
    existing.map((r) => `${r.symbol}|${r.actionDate}|${r.kind}`),
  );
  const inserts: Array<typeof schema.corporateActions.$inferInsert> = [];
  const add = (row: typeof schema.corporateActions.$inferInsert): void => {
    const key = `${row.symbol}|${row.actionDate}|${row.kind}`;
    if (have.has(key)) return;
    have.add(key);
    inserts.push(row);
  };
  // Seed: 00662 富邦 NASDAQ-100 1 拆 5, effective 2026-11-17
  // (user-confirmed). 006208's proposed 1-for-7 is NOT seeded.
  // The split seed is inserted FIRST, on its own, so a failure in
  // the calendar-dividend pass below can never leave the table
  // without the one row the price adjuster depends on. (The same
  // row is also seeded by migration 0012 for databases that have
  // never run a strategy action.)
  add({
    symbol: "00662",
    actionDate: "2026-11-17",
    kind: "split",
    ratio: 5,
    cashAmount: null,
    source: "使用者確認（2026-11-30）",
    note: "1 拆 5（每 1 股拆為 5 股），2026-11-17 生效",
  });
  // Seed: 00631L 元大台灣50正2 1 拆 22, effective 2026-03-31
  // (per the 轉折通道 strategy report shared 2026-12-12; verified
  // against TWSE STOCK_DAY: 2026-03-24 close 443.15, next session
  // 2026-03-31 close 19.26). 00631L is sim-only (not on the
  // watchlist), so this row only restates its pre-split STOCK_DAY
  // history onto the post-split scale wherever bars are adjusted.
  add({
    symbol: "00631L",
    actionDate: "2026-03-31",
    kind: "split",
    ratio: 22,
    cashAmount: null,
    source: "轉折通道策略報告（2026-12-12 分享）＋證交所 STOCK_DAY 核對",
    note: "1 拆 22（每 1 股拆為 22 股），2026-03-31 生效",
  });
  // Seed: 0050 元大台灣50 1 拆 4, first post-split session
  // 2025-06-18 (verified against the stored STOCK_DAY bars:
  // 2025-06-10 close 188.65, next session 2025-06-18 close
  // 47.57; the same 2025 1-for-4 split the seasonality repair
  // documented on 2026-12-01). Without this row every backtest
  // window crossing June 2025 — reachable once listed bars load
  // the backfilled history instead of only the recent window —
  // showed a fabricated ~-73% drop at the split.
  add({
    symbol: "0050",
    actionDate: "2025-06-18",
    kind: "split",
    ratio: 4,
    cashAmount: null,
    source: "證交所 STOCK_DAY 核對（2025-06-10 收 188.65、次一交易日 2025-06-18 收 47.57）",
    note: "1 拆 4（每 1 股拆為 4 股），2025-06-18 起以分割後價格交易",
  });
  // Seed: 00685L 群益臺灣加權正2 1 拆 24, resumed trading
  // 2026-07-07 (TWSE 分割/反分割預告表 ratio 24; pre-split last
  // close 2026-06-30 NT$306, reference price NT$12.75).
  // Seed: 0053 元大科技市值 1 拆 8, resumed trading 2026-12-08
  // (TWSE 分割/反分割預告表 ratio 8; pre-split last close
  // 2026-12-01 NT$214.75, reference price NT$26.84).
  // Both surfaced by the ETF card list's year-return series,
  // which showed fabricated ~-90% returns across the splits.
  add({
    symbol: "00685L",
    actionDate: "2026-07-07",
    kind: "split",
    ratio: 24,
    cashAmount: null,
    source: "證交所分割/反分割預告表（比率 24）",
    note: "1 拆 24，2026-07-07 恢復交易",
  });
  add({
    symbol: "0053",
    actionDate: "2026-12-08",
    kind: "split",
    ratio: 8,
    cashAmount: null,
    source: "證交所分割/反分割預告表（比率 8）",
    note: "1 拆 8，2026-12-08 恢復交易",
  });
  if (inserts.length > 0) {
    // Idempotent replay: the (symbol, action_date, kind) unique
    // index drops any row a concurrent sync already wrote.
    await db
      .insert(schema.corporateActions)
      .values(inserts)
      .onConflictDoNothing();
    inserts.length = 0;
  }
  // Cash dividends from the calendar's own ex-dividend records.
  // Per-symbol: one symbol's calendar read failing must not abort
  // the whole sync (it previously could, leaving the table empty).
  for (const symbol of NAME_BY_SYMBOL.keys()) {
    let coverage: Awaited<ReturnType<typeof loadDividendRecords>>;
    try {
      coverage = await loadDividendRecords(ctx, symbol);
    } catch {
      continue;
    }
    for (const rec of coverage.records) {
      add({
        symbol,
        actionDate: rec.date,
        kind: "cash_dividend",
        ratio: null,
        cashAmount: rec.amountPerShare,
        source: "行事曆除息事件（證交所／櫃買中心除權除息預告＋使用者確認紀錄）",
        note: `現金股利每股 NT$${rec.amountPerShare}`,
      });
    }
  }
  if (inserts.length > 0) {
    await db
      .insert(schema.corporateActions)
      .values(inserts)
      .onConflictDoNothing();
  }
}

export async function getCorporateActions(
  ctx: Ctx,
  symbol: string,
): Promise<CorpActionRow[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.corporateActions)
    .where(eq(schema.corporateActions.symbol, symbol))
    .orderBy(asc(schema.corporateActions.actionDate));
  return rows.map((r) => ({
    symbol: r.symbol,
    actionDate: r.actionDate,
    kind: r.kind,
    ratio: r.ratio,
    cashAmount: r.cashAmount,
    source: r.source,
    note: r.note,
  }));
}

export type BarRow = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Traded volume in shares; null where the source has none
   *  (the TAIEX index history). Feeds the layer-2 volume models. */
  volume?: number | null;
};

/** Restates pre-action sessions for the given corporate actions.
 *  Actions apply in chronological order: a cash dividend is
 *  subtracted at the per-share scale of its own date, and a later
 *  split then divides the already-subtracted prices — so a
 *  pre-split dividend of NT$2 under a later 1-for-4 split restates
 *  earlier prices by NT$0.50, not NT$2. (Descending order, the
 *  previous behaviour, subtracted the full pre-split amount from
 *  split-divided prices whenever both kinds were present.) */
export function adjustRowsForActions(
  rows: BarRow[],
  actions: CorpActionRow[],
  includeCash: boolean,
): BarRow[] {
  if (actions.length === 0) return rows;
  const sorted = [...actions].sort((a, b) =>
    a.actionDate.localeCompare(b.actionDate),
  );
  const out = rows.map((r) => ({ ...r }));
  for (const a of sorted) {
    for (const r of out) {
      if (r.date >= a.actionDate) continue;
      if (a.kind === "split" && a.ratio != null && a.ratio > 0) {
        r.open /= a.ratio;
        r.high /= a.ratio;
        r.low /= a.ratio;
        r.close /= a.ratio;
        // Restate pre-split volume in post-split shares too, so volume
        // models don't see a fabricated jump at the split date.
        r.volume = r.volume != null ? r.volume * a.ratio : r.volume;
      } else if (
        a.kind === "cash_dividend" &&
        includeCash &&
        a.cashAmount != null &&
        a.cashAmount > 0
      ) {
        r.open = Math.max(r.open - a.cashAmount, 0.01);
        r.high = Math.max(r.high - a.cashAmount, 0.01);
        r.low = Math.max(r.low - a.cashAmount, 0.01);
        r.close = Math.max(r.close - a.cashAmount, 0.01);
      }
    }
  }
  return out;
}

// --- Backtest plumbing ------------------------------------------------------

export type StrategyBarsResult = {
  rows: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume?: number | null;
  }>;
  isIndex: boolean;
  name: string;
  historyNote: string;
};

export const LISTED_HISTORY_NOTE =
  "上市個股逐日 OHLC：證交所 STOCK_DAY 月報（本站已回補日線自 2023-01-01 起、0050 自 2017 年起，近 14 個月即時補齊）";

/** Backfilled daily bars for one listed code from the local
 *  twse_daily_bars store (STOCK_DAY / MI_INDEX rows the background
 *  backfill stored, target 2023-01-01), restricted to
 *  [fromIso, toIso]. Empty when the store has nothing for the code
 *  in that span — the caller then relies on the recent-bars path
 *  alone, exactly as before this store existed. */
export async function loadStoredStrategyBars(
  ctx: Ctx,
  symbol: string,
  fromIso: string,
  toIso: string,
): Promise<StrategyBarsResult["rows"]> {
  try {
    const db = ctx.db<typeof schema>();
    const rows = await db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          eq(schema.twseDailyBars.code, symbol),
          gte(schema.twseDailyBars.date, fromIso),
          lte(schema.twseDailyBars.date, toIso),
        ),
      )
      .orderBy(asc(schema.twseDailyBars.date));
    return rows
      .filter((r) => r.close > 0)
      .map((r) => ({
        date: r.date,
        open: r.open ?? r.close,
        high: r.high ?? r.close,
        low: r.low ?? r.close,
        close: r.close,
        volume: r.volumeShares,
      }));
  } catch {
    return [];
  }
}

// --- Dividend records from the calendar -----------------------------------
//
// The dividend-reinvestment strategy's only dividend source is the
// 行事曆's own ex-dividend events (calendar_events, kind "exdiv") —
// the user-confirmed known rows and the TWSE / TPEx forecast tables
// refreshCalendar maintains. An event counts only when its title
// marks it as the ex-dividend day itself (the payment-day rows are
// also kind "exdiv" and must not double-count) and its detail text
// carries a parseable per-share cash amount. Coverage is whatever
// the calendar actually holds — the response reports the record
// count and span so the page can state it honestly.

type DividendCoverage = {
  records: DividendRecord[];
  /** Earliest / latest record date for the symbol, any window. */
  from: string | null;
  to: string | null;
};

export async function loadDividendRecords(
  ctx: Ctx,
  symbol: string,
): Promise<DividendCoverage> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.calendarEvents)
    .where(
      and(
        eq(schema.calendarEvents.kind, "exdiv"),
        eq(schema.calendarEvents.symbol, symbol),
      ),
    )
    .orderBy(asc(schema.calendarEvents.date));
  const byDate = new Map<string, number>();
  for (const r of rows) {
    if (r.title.includes("發放")) continue;
    if (!r.title.includes("除息") && !r.title.includes("除權息")) continue;
    const m = r.detail.match(/NT\$\s*([0-9]+(?:\.[0-9]+)?)/);
    if (!m?.[1]) continue;
    const amount = Number.parseFloat(m[1]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, amount);
  }
  const records = [...byDate.entries()]
    .map(([date, amountPerShare]) => ({ date, amountPerShare }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    records,
    from: records[0]?.date ?? null,
    to: records[records.length - 1]?.date ?? null,
  };
}

// ---------------------------------------------------------------------------
// 模擬交易 (three-layer restructure, 2026-12-01): two zones. The
// 策略比較 zone holds the paper accounts (sim_accounts /
// sim_positions / sim_trades). The original four (gp_model /
// ma_cross / dca / buyhold) all opened 2026-12-02 with NT$1,000,000
// cash and zero shares; two method accounts joined on 2026-12-08
// (weekly = 方法6・週期望值， hht = 方法7・HHT) under the same
// rules — NT$1,000,000 cash opening on the day the account is first
// seeded, the same three daily checkpoints (09:05 / 12:10 / 13:20)
// and the same backtest real-mode cost rules (commission 0.1425% x
// 0.6 min NT$20; sell tax 0.3% stocks / 0.1% ETFs) — only the
// strategy differs, so the comparison reflects the strategies
// themselves. Both method accounts trade only 0050, because methods
// six and seven predict the TAIEX itself. A strategy-library
// template account (bbands = 布林帶均值回歸， 20-session 2σ) joined
// the same day under the same opening / checkpoint / cost rules,
// trading only 0050 as the TAIEX proxy. Backtest tables are never
// written from here.
//
// 2026-12-09 additions (user requests): (1) each comparison
// account's key parameters are tunable from its own panel on the
// 模擬交易 page (sim_account_params / sim_account_param_log,
// SIM_PARAM_DEFS below) — checkpoints read the active set, so a
// change steers future checkpoints only. (2) The mantra ledger
// (positions / portfolio_trades, zero-fee) joins the comparison
// ranking on the same starting line: its current era 1 opened
// 2026-12-09 with NT$1,000,000 cash and zero shares. (The
// original 2026-11-26 era 1 was cleared on 2026-12-10 and the
// surviving account renumbered to era 1 — see MANTRA_ERA_START.)
// ---------------------------------------------------------------------------

export const SIM_OPEN_DATE = "2026-12-02";

export const SIM_TEMPLATE_ACCOUNTS: Array<{
  key: string;
  label: string;
  ruleNote: string;
  // Accounts added after the original 2026-12-02 opening open on
  // the day they are first seeded (dynamicStart) instead of being
  // backdated to SIM_OPEN_DATE — their ledgers only ever contain
  // checkpoints that actually ran after they existed.
  dynamicStart?: boolean;
  // Fixed opening session for an account whose opening state is
  // pinned to a stated close (the 轉折通道 account opens at the
  // 2026-12-11 close); overrides dynamicStart / SIM_OPEN_DATE.
  openDate?: string;
}> = [
  {
    key: "gp_model",
    label: methodNames.gp,
    ruleNote:
      "方法 1 技術子模型的大盤訊號決定全帳進出：上漲機率 ≥55% 時現金全數買進 0050（大盤代理）、≤45% 時 0050 全數賣出轉現金，介於中間維持現狀。門檻預設 55／45（與回測範本相同），可於參數區調整。",
  },
  {
    key: "ma_cross",
    label: "雙均線交叉（DMAC）",
    ruleNote:
      "21 檔逐檔各自的雙均線訊號（預設 SMA 10／50，比照回測範本；天數可於參數區調整）：黃金交叉買進至等權重目標（帳本總值 ÷ 21）、死亡交叉全數賣出。均線以 Yahoo Finance 日線收盤計算，穿越以檢查點當下價格判定。",
  },
  {
    key: "dca",
    label: "定期定額（DCA）",
    ruleNote:
      "每月第一個交易日的 09:05 檢查點固定 NT$10,000 買進 0050（預設金額比照回測範本，可於參數區調整；整數股數、餘額留現金），其餘時點不動作。",
  },
  {
    key: "buyhold",
    label: "買進持有（對照基準）",
    ruleNote:
      "開局第一個檢查點按開局投入比例（預設 100%，可於參數區調整）買進 0050（整張為單位），其餘現金保留不動，之後不再交易，作為對照基準。",
  },
  {
    key: "weekly",
    label: methodNames.weekly,
    ruleNote:
      "方法 6・週期望值預測的操作帳：每週五收盤後鎖定的下週期望值決定整週部位——把 3 個月與 6 個月兩窗口的期望週漲幅平均，再以持平帶（預設 ±0.3%，可於參數區調整）判方向：平均期望值偏漲時現金全數買進 0050 持有、偏跌時 0050 全數賣出轉現金、持平則維持現狀不動。交易在下一個交易日的檢查點以即時價執行（鎖定在週五 21:35、晚於當日檢查點），部位維持到次週五的新鎖定生效為止。方法 6 預測的對象是加權指數，故只交易 0050（大盤代理）。",
    dynamicStart: true,
  },
  {
    key: "hht",
    label: methodNames.hht,
    ruleNote:
      "方法 7・HHT 週期預測的操作帳：每日鎖定預測（07:30 定案優先，無定案時用前晚 21:30 初估；被標記資料品質問題的鎖定不採用）決定當日部位——偏漲時現金全數買進 0050 持有、偏跌時 0050 全數賣出轉現金、持平維持現狀。帳戶另有跟進門檻（預設：偏漲鎖定機率 ≥55% 才買進、偏跌 ≤45% 才賣出，可於參數區調整），未達門檻時維持現狀。方法 7 預測的對象是加權指數，故只交易 0050（大盤代理）。當日尚無鎖定時不交易。",
    dynamicStart: true,
  },
  {
    key: "bbands",
    // Display name per the user (2026-12-10): 布林通道. This is
    // the SAME account as 方法8・布林帶均值回歸 (the strategy
    // library's Bollinger mean-reversion template, 0050 only,
    // 20-session 2σ) — the label leads with 布林通道 so the user
    // recognises it in the comparison table; the rule note keeps
    // the method-8 identity explicit.
    label: methodNames.bbands,
    ruleNote:
      "回測範本「方法 8・布林帶均值回歸」的操作帳（預設 20 日、2σ，比照回測範本；天數與倍數可於參數區調整）：以 0050 日線收盤計算布林帶，檢查點價格下穿下軌時現金全數買進 0050、上穿上軌時 0050 全數賣出轉現金，未穿越維持現狀。策略標的以 0050 為加權指數代理，故只交易 0050。",
    dynamicStart: true,
  },
  {
    // 轉折通道 (added 2026-12-13, user request: a ninth paper
    // account following 陳柊豪's shared 台股轉折通道策略 report).
    // Opening state is pinned to the 2026-12-11 close: NT$1,000,000
    // cash, zero shares, then the opening allocation buys 0050 with
    // 50% of the cash at that close (target 0.5x), the rest stays
    // cash. Afterwards the daily-close channel signal (log prices,
    // 14-day ATR, pivot confirmation, S = log midpoint of the
    // channel) sets the target multiple — 1.5x = 50% 0050 + 50%
    // 00631L, 0.5x = 50% 0050 + 50% cash — adjusted at the next
    // session's close by the closing batch, rebalancing only when
    // the actual multiple deviates from target by more than 0.1.
    // Signal rule: single k=3 until the 2026-12-18 session; from
    // the 2026-12-21 close (user decision that day, after the
    // close, before the next session's adjustment) the five-k
    // vote — k = 1.5 / 2 / 2.5 / 3 / 4 independent state machines
    // on the same ATR, >= 3 bullish votes = 1.5x, else 0.5x.
    key: "channel",
    label: "轉折通道",
    ruleNote:
      "照轉折通道策略報告的操作帳：每個交易日收盤後以加權指數日線算一次訊號（對數價格、ATR 14 天、轉折點確認、S 為通道上下緣對數中點），訊號決定目標倍數——偏多 1.5 倍（50% 0050＋50% 00631L 台灣50正2）、偏空 0.5 倍（50% 0050＋50% 現金，仍是做多半倉）；訊號變了在下一個交易日收盤調整到位，實際倍數偏離目標超過 0.1 才再平衡。2026-12-21 收盤訊號起改五 k 投票版（使用者當日收盤後決定）：同一條 ATR 14 天跑 k=1.5／2／2.5／3／4 五套獨立狀態機，每天數偏多票數，≥3 票目標 1.5 倍、≤2 票 0.5 倍；2026-12-18 以前的訊號與帳本紀錄維持單一 k=3、不重算，畫面上的通道上下緣／S 是 k=3 參考通道。2026-12-21 當日訊號在改版決定前已依 k=3 鎖定存檔（偏空 0.5 倍），該筆鎖定不重寫、標明 k=3 版；執行目標自該日起依五 k 投票（當日 3/5 票偏多），2026-12-22 起的每日鎖定改記五 k 投票版與票數。再平衡成交價計滑價 5 bps：買入以收盤價×1.0005、賣出以收盤價×0.9995，滑價成本與手續費分開記錄於交易明細。開局以 2026-12-11 收盤為準：現金 NT$1,000,000、零持股，先以 50% 資金買進 0050、其餘現金（目標 0.5 倍）。00631L 行情走證交所 STOCK_DAY，2026-03-31 的 1 拆 22 已還原處理。本帳只在每日收盤批次調整，不在盤中檢查點交易；每日訊號收盤後鎖定存檔、逐日累積（自 2026-12-14 起，半年後再評）。",
    openDate: "2026-12-11",
  },
];
