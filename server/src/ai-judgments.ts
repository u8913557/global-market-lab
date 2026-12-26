import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  sql,
} from "drizzle-orm";
import {
  ETF_ISSUERS,
  fetchEtfConstituents,
} from "./etf-constituents";
import {
  aiFmtPct,
  aiModelStateOut,
  aiModelStateToOut,
  aiSignalRowOut,
  loadAiModelState,
  loadCombinedPositions,
  type AiFactorKey,
  type AiModelState,
  type AiSignalsOut,
  type CombinedPosition,
} from "./shared-ai-judgments";
import {
  NAME_BY_SYMBOL,
  WATCHLIST_STOCKS,
  dispatchAgentNotification,
  latestQuoteBySymbol,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import { askAnswerNumbersOk, computeAiSignals } from "./market-ai-analysis";
import { doRefreshQuote } from "./market-quote-refresh";
import { fetchTaifexFutures } from "./market-report-inputs";
import { loadMopsAnnouncements } from "./market-announcements";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import {
  isoAddDays,
} from "./shared-etf-history";

export async function runEtfConstituentsRefresh(
  ctx: Ctx,
  force = false,
): Promise<{
  ok: boolean;
  message: string;
  results: Array<{
    etfCode: string;
    issuer: string;
    source: string | null;
    ok: boolean;
    skipped: boolean;
    dataDate: string | null;
    count: number;
    error: string | null;
  }>;
}> {
  const db = ctx.db<typeof schema>();
  // Incremental by default (2026-12-23 入庫）: an ETF whose stored
  // snapshot was fetched within 25 days (monthly cadence) is not
  // downloaded again; only missing/stale ETFs fetch. force=true
  // (the card's 全部重抓） refetches every issuer explicitly.
  const freshCutoff = Date.now() - 25 * 24 * 60 * 60 * 1000;
  const latestByEtf = new Map<
    string,
    { dataDate: string; fetchedAt: number; count: number; source: string }
  >();
  if (!force) {
    const storedRows = await db
      .select({
        etfCode: schema.etfConstituents.etfCode,
        dataDate: schema.etfConstituents.dataDate,
        fetchedAt: sql<number>`max(${schema.etfConstituents.fetchedAt})`,
        count: sql<number>`count(*)`,
        source: sql<string>`max(${schema.etfConstituents.source})`,
      })
      .from(schema.etfConstituents)
      .groupBy(schema.etfConstituents.etfCode, schema.etfConstituents.dataDate);
    for (const r of storedRows) {
      const cur = latestByEtf.get(r.etfCode);
      if (!cur || r.dataDate > cur.dataDate) {
        latestByEtf.set(r.etfCode, {
          dataDate: r.dataDate,
          fetchedAt: r.fetchedAt ?? 0,
          count: r.count,
          source: r.source ?? "",
        });
      }
    }
  }
  const toFetch = ETF_ISSUERS.filter((meta) => {
    if (force) return true;
    const latest = latestByEtf.get(meta.etfCode);
    return !latest || latest.fetchedAt < freshCutoff;
  });
  const settled = await Promise.allSettled(
    toFetch.map(({ etfCode }) => fetchEtfConstituents(etfCode)),
  );
  const results: Array<{
    etfCode: string;
    issuer: string;
    source: string | null;
    ok: boolean;
    skipped: boolean;
    dataDate: string | null;
    count: number;
    error: string | null;
  }> = [];
  for (const meta of ETF_ISSUERS) {
    if (toFetch.some((m) => m.etfCode === meta.etfCode)) continue;
    const latest = latestByEtf.get(meta.etfCode);
    results.push({
      etfCode: meta.etfCode,
      issuer: meta.issuer,
      source: latest?.source || null,
      ok: true,
      skipped: true,
      dataDate: latest?.dataDate ?? null,
      count: latest?.count ?? 0,
      error: null,
    });
  }
  let stored = 0;
  for (let i = 0; i < toFetch.length; i++) {
    const meta = toFetch[i];
    const outcome = settled[i];
    if (!meta || !outcome) continue;
    if (outcome.status === "rejected") {
      const reason =
        outcome.reason instanceof Error
          ? outcome.reason.message
          : String(outcome.reason);
      results.push({
        etfCode: meta.etfCode,
        issuer: meta.issuer,
        source: null,
        ok: false,
        skipped: false,
        dataDate: null,
        count: 0,
        error: reason.slice(0, 160),
      });
      continue;
    }
    const snap = outcome.value;
    let storedCount = snap.rows.length;
    try {
      // Dedupe by constituent code (last wins): a repeated code in
      // one upsert statement makes SQLite reject the whole batch
      // ("ON CONFLICT DO UPDATE command cannot affect row a second
      // time"), and the unique index would reject it either way.
      const byCode = new Map<string, (typeof snap.rows)[number]>();
      for (const r of snap.rows) byCode.set(r.code, r);
      const rows = [...byCode.values()];
      storedCount = rows.length;
      const now = new Date();
      // Upsert, never delete-then-insert (P0-12): with no transaction
      // available, deleting the same-date snapshot first meant a
      // mid-insert failure (or a concurrent refresh colliding on
      // etf_constituents_unique) destroyed the stored snapshot.
      // Upserting on (etf_code, data_date, constituent_code) leaves
      // the old snapshot intact until each replacement row lands.
      for (let j = 0; j < rows.length; j += 100) {
        await db
          .insert(schema.etfConstituents)
          .values(
            rows.slice(j, j + 100).map((r) => ({
              etfCode: snap.etfCode,
              issuer: snap.issuer,
              source: snap.source,
              constituentCode: r.code,
              constituentName: r.name,
              weight: r.weight,
              dataDate: snap.dataDate,
              fetchedAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: [
              schema.etfConstituents.etfCode,
              schema.etfConstituents.dataDate,
              schema.etfConstituents.constituentCode,
            ],
            set: {
              issuer: sql`excluded.issuer`,
              source: sql`excluded.source`,
              constituentName: sql`excluded.constituent_name`,
              weight: sql`excluded.weight`,
              fetchedAt: sql`excluded.fetched_at`,
            },
          });
      }
      // Only after every new row is stored, drop same-date rows the
      // new snapshot no longer lists. If this cleanup fails, a few
      // stale rows linger until the next refresh — the snapshot
      // itself is never lost.
      const existing = await db
        .select({ code: schema.etfConstituents.constituentCode })
        .from(schema.etfConstituents)
        .where(
          and(
            eq(schema.etfConstituents.etfCode, snap.etfCode),
            eq(schema.etfConstituents.dataDate, snap.dataDate),
          ),
        );
      const staleCodes = existing
        .map((r) => r.code)
        .filter((code) => !byCode.has(code));
      for (let j = 0; j < staleCodes.length; j += 100) {
        await db
          .delete(schema.etfConstituents)
          .where(
            and(
              eq(schema.etfConstituents.etfCode, snap.etfCode),
              eq(schema.etfConstituents.dataDate, snap.dataDate),
              inArray(
                schema.etfConstituents.constituentCode,
                staleCodes.slice(j, j + 100),
              ),
            ),
          );
      }
    } catch (err) {
      // One ETF's write failure must not abort the remaining ETFs or
      // lose their results; its previous snapshot stays as stored.
      const reason = err instanceof Error ? err.message : String(err);
      results.push({
        etfCode: snap.etfCode,
        issuer: snap.issuer,
        source: snap.source,
        ok: false,
        skipped: false,
        dataDate: snap.dataDate,
        count: 0,
        error: `寫入失敗：${reason}`.slice(0, 160),
      });
      continue;
    }
    stored += 1;
    results.push({
      etfCode: snap.etfCode,
      issuer: snap.issuer,
      source: snap.source,
      ok: true,
      skipped: false,
      dataDate: snap.dataDate,
      count: storedCount,
      error: null,
    });
  }
  if (stored > 0) ctx.invalidateQueries();
  const skippedCount = results.filter((r) => r.skipped).length;
  const failed = results.filter((r) => !r.ok);
  const viaCmoney = results.filter(
    (r) => r.ok && r.source === "CMoney 持股明細",
  );
  const cmoneyNote =
    viaCmoney.length > 0
      ? `其中 ${viaCmoney.map((r) => r.etfCode).join("、")} 官網無法取得，以 CMoney 持股明細補齊。`
      : "";
  return {
    ok: stored > 0 || skippedCount > 0,
    message:
      (failed.length === 0
        ? stored > 0
          ? `ETF 成分股已更新：${stored} 檔取得${skippedCount > 0 ? `，${skippedCount} 檔存檔未滿 25 天未重複下載` : "，全數取得"}。`
          : `ETF 成分股存檔皆未滿 25 天，本次未重複下載（${skippedCount} 檔沿用存檔）。`
        : `ETF 成分股已更新 ${stored} 檔；${failed
            .map((r) => r.etfCode)
            .join("、")} 未取得，卡片上會顯示待更新。`) + cmoneyNote,
    results,
  };
}

export async function saveAiModelState(
ctx: Ctx,
patch: Partial<{
version: number;
weights: Record<AiFactorKey, number>;
upThreshold: number;
downThreshold: number;
rangeK: number;
confidenceCap: number;
alertsSeeded: boolean;
judgmentNotify: boolean;
}>,
): Promise<AiModelState> {
await loadAiModelState(ctx);
const db = ctx.db<typeof schema>();
await db
.update(schema.aiModelState)
.set({
...(patch.version!= null? { version: patch.version}: {}),
...(patch.weights
? { weightsJson: JSON.stringify(patch.weights)}
: {}),
...(patch.upThreshold!= null
? { upThreshold: patch.upThreshold}
: {}),
...(patch.downThreshold!= null
? { downThreshold: patch.downThreshold}
: {}),
...(patch.rangeK!= null? { rangeK: patch.rangeK}: {}),
...(patch.confidenceCap!= null
? { confidenceCap: patch.confidenceCap}
: {}),
...(patch.alertsSeeded!= null
? { alertsSeeded: patch.alertsSeeded? 1: 0}
: {}),
...(patch.judgmentNotify!= null
? { judgmentNotify: patch.judgmentNotify? 1: 0}
: {}),
updatedAt: new Date(),
})
.where(eq(schema.aiModelState.id, 1));
return loadAiModelState(ctx);
}

// ---------------------------------------------------------------------------
// 到價提醒
// ---------------------------------------------------------------------------

export const AI_DEFAULT_ALERT_LEVELS: Array<{
pct: number;
direction: "below" | "above";
label: string;
}> = [
{ pct: -10, direction: "below", label: "成本 -10% 警戒"},
{ pct: -20, direction: "below", label: "成本 -20% 風險"},
{ pct: 0, direction: "above", label: "漲回成本"},
{ pct: 15, direction: "above", label: "成本 +15% 獲利檢視"},
];

type PriceAlertRow = typeof schema.priceAlerts.$inferSelect;

function alertTargetPrice(
alert: PriceAlertRow,
positions: Map<string, CombinedPosition>,
): number | null {
if (alert.kind === "custom") return alert.targetPrice;
if (alert.pct == null) return null;
if (alert.kind === "cost_pct") {
const pos = positions.get(alert.symbol);
if (!pos || pos.avgCost <= 0) return null;
return round2(pos.avgCost * (1 + alert.pct / 100));
}
if (alert.referencePrice == null || alert.referencePrice <= 0) return null;
return round2(alert.referencePrice * (1 + alert.pct / 100));
}

export function alertConditionMet(
direction: "below" | "above",
price: number,
target: number,
): boolean {
return direction === "below"? price <= target: price >= target;
}

// Silent re-arm band: the price must recover 0.5% past the level
// before the same level can fire again.
function alertRecovered(
direction: "below" | "above",
price: number,
target: number,
): boolean {
return direction === "below"
? price > target * 1.005
: price < target * 0.995;
}

const priceAlertOut = z.object({
id: z.number(),
symbol: z.string(),
name: z.string(),
kind: z.enum(["cost_pct", "reference_pct", "custom"]),
direction: z.enum(["below", "above"]),
pct: z.number().nullable(),
targetPrice: z.number().nullable(),
referencePrice: z.number().nullable(),
label: z.string(),
enabled: z.boolean(),
state: z.enum(["armed", "triggered"]),
currentPrice: z.number().nullable(),
priceDate: z.string().nullable(),
distancePct: z.number().nullable(),
avgCost: z.number().nullable(),
shares: z.number(),
lastTriggeredAt: z.string().nullable(),
});

const priceAlertEventOut = z.object({
id: z.number(),
alertId: z.number(),
symbol: z.string(),
name: z.string(),
label: z.string(),
direction: z.enum(["below", "above"]),
price: z.number(),
targetPrice: z.number(),
tradeDate: z.string(),
tradeTime: z.string(),
notified: z.boolean(),
message: z.string(),
createdAt: z.string(),
});

export const priceAlertsResponse = z.object({
ok: z.boolean(),
message: z.string(),
alerts: z.array(priceAlertOut),
events: z.array(priceAlertEventOut),
lastCheckedAt: z.string().nullable(),
quoteDate: z.string().nullable(),
});

type PriceAlertsOut = z.infer<typeof priceAlertsResponse>;

async function seedDefaultCostAlerts(
ctx: Ctx,
): Promise<{ created: number}> {
const state = await loadAiModelState(ctx);
if (state.alertsSeeded) return { created: 0};
const db = ctx.db<typeof schema>();
const [positions, quotes, existing] = await Promise.all([
loadCombinedPositions(ctx),
latestQuoteBySymbol(ctx),
db.select().from(schema.priceAlerts),
]);
const have = new Set(
existing
.filter((a) => a.kind === "cost_pct")
.map((a) => `${a.symbol}|${a.pct}`),
);
let created = 0;
for (const pos of positions.values()) {
const price = quotes.get(pos.symbol)?.latest?? null;
for (const level of AI_DEFAULT_ALERT_LEVELS) {
if (have.has(`${pos.symbol}|${level.pct}`)) continue;
const target = round2(pos.avgCost * (1 + level.pct / 100));
// Already past the level at seed time: start latched, no
// retroactive notification for a crossing nobody saw live.
const already =
price!= null && alertConditionMet(level.direction, price, target);
await db.insert(schema.priceAlerts).values({
symbol: pos.symbol,
name: pos.name,
kind: "cost_pct",
direction: level.direction,
pct: level.pct,
label: level.label,
state: already? "triggered": "armed",
lastPrice: price,
});
created += 1;
}
}
await saveAiModelState(ctx, { alertsSeeded: true});
return { created};
}

export async function loadPriceAlerts(ctx: Ctx): Promise<PriceAlertsOut> {
await seedDefaultCostAlerts(ctx);
const db = ctx.db<typeof schema>();
const [rows, eventRows, positions, quotes] = await Promise.all([
db
.select()
.from(schema.priceAlerts)
.orderBy(asc(schema.priceAlerts.symbol), asc(schema.priceAlerts.id)),
db
.select()
.from(schema.priceAlertEvents)
.orderBy(desc(schema.priceAlertEvents.id))
.limit(30),
loadCombinedPositions(ctx),
latestQuoteBySymbol(ctx),
]);
let lastCheckedAt: string | null = null;
let quoteDate: string | null = null;
const alerts = rows.map((a) => {
const target = alertTargetPrice(a, positions);
const quote = quotes.get(a.symbol);
const price = quote?.latest?? null;
if (quote?.tradeDate && (!quoteDate || quote.tradeDate > quoteDate)) {
quoteDate = quote.tradeDate;
}
if (a.lastCheckedAt) {
const iso = a.lastCheckedAt.toISOString();
if (!lastCheckedAt || iso > lastCheckedAt) lastCheckedAt = iso;
}
const pos = positions.get(a.symbol);
return {
id: a.id,
symbol: a.symbol,
name: a.name || NAME_BY_SYMBOL.get(a.symbol) || a.symbol,
kind: a.kind,
direction: a.direction,
pct: a.pct,
targetPrice: target,
referencePrice: a.referencePrice,
label: a.label,
enabled: a.enabled === 1,
state: a.state,
currentPrice: price,
priceDate: quote?.tradeDate?? null,
distancePct:
price!= null && target!= null && target > 0
? round2((price / target - 1) * 100)
: null,
avgCost: pos? round2(pos.avgCost): null,
shares: pos?.shares?? 0,
lastTriggeredAt: a.lastTriggeredAt?.toISOString()?? null,
};
});
return {
ok: true,
message: "到價提醒已載入",
alerts,
events: eventRows.map((e) => ({
id: e.id,
alertId: e.alertId,
symbol: e.symbol,
name: e.name,
label: e.label,
direction: e.direction,
price: e.price,
targetPrice: e.targetPrice,
tradeDate: e.tradeDate,
tradeTime: e.tradeTime,
notified: e.notified === 1,
message: e.message,
createdAt: e.createdAt.toISOString(),
})),
lastCheckedAt,
quoteDate,
};
}

export const checkAlertsResponse = z.object({
ok: z.boolean(),
message: z.string(),
checked: z.number(),
triggered: z.array(priceAlertEventOut),
rearmed: z.number(),
quoteDate: z.string().nullable(),
});

export async function checkPriceAlerts(
ctx: Ctx,
opts: { force?: boolean; notify?: boolean},
): Promise<z.infer<typeof checkAlertsResponse>> {
const now = taipeiNowParts();
const inHours =
now.dow >= 1 &&
now.dow <= 5 &&
now.minutes >= 9 * 60 &&
now.minutes <= 13 * 60 + 35;
if (!inHours &&!opts.force) {
return {
ok: true,
message: "非台股盤中時段（週一至週五 09:00–13:35），本次未檢查",
checked: 0,
triggered: [],
rearmed: 0,
quoteDate: null,
};
}
await seedDefaultCostAlerts(ctx);
const refresh = await doRefreshQuote(ctx, { force: true});
// Freshness gate: intraday, a stale anchor quote never fires (or
// re-arms) an alert — the refresh verdict already names the
// source, quote time and reason. A manual force check outside
// session hours may still judge the latest stored close.
if (inHours && refresh.quoteHealth.stale) {
return {
ok: false,
message: `報價過期，本次未檢查到價提醒：${refresh.quoteHealth.staleReason ?? refresh.message}（來源 ${refresh.quoteHealth.sourceLabel}，報價 ${refresh.quoteHealth.tradeDate ?? "—"} ${refresh.quoteHealth.tradeTime ?? ""}）`,
checked: 0,
triggered: [],
rearmed: 0,
quoteDate: refresh.quoteHealth.tradeDate,
};
}
const db = ctx.db<typeof schema>();
const [rows, positions, quotes] = await Promise.all([
db
.select()
.from(schema.priceAlerts)
.where(eq(schema.priceAlerts.enabled, 1)),
loadCombinedPositions(ctx),
latestQuoteBySymbol(ctx),
]);
const checkedAt = new Date();
const newEvents: Array<z.infer<typeof priceAlertEventOut>> = [];
let rearmed = 0;
let checked = 0;
let quoteDate: string | null = null;
for (const alert of rows) {
const target = alertTargetPrice(alert, positions);
const quote = quotes.get(alert.symbol);
const price = quote?.latest?? null;
if (target == null || price == null ||!quote) continue;
// Intraday checks only judge today's quotes (scheduled or
// manual); a stale quote must never fire an alert. Manual force
// checks outside session hours may use the latest stored close
// and say so via quoteDate.
if (inHours && quote.tradeDate!== now.today) continue;
if (!opts.force && quote.tradeDate!== now.today) continue;
checked += 1;
if (!quoteDate || quote.tradeDate > quoteDate) {
quoteDate = quote.tradeDate;
}
const met = alertConditionMet(alert.direction, price, target);
if (alert.state === "armed" && met) {
const name = alert.name || NAME_BY_SYMBOL.get(alert.symbol) || "";
const dirText = alert.direction === "below"? "跌到": "漲到";
const message = `${alert.symbol} ${name} ${alert.label}：現價 ${price} 已${dirText}提醒價 ${target}（報價 ${quote.tradeDate} ${quote.tradeTime}，${quote.sourceLabel}）`;
const inserted = await db
.insert(schema.priceAlertEvents)
.values({
alertId: alert.id,
symbol: alert.symbol,
name,
label: alert.label,
direction: alert.direction,
price,
targetPrice: target,
tradeDate: quote.tradeDate,
tradeTime: quote.tradeTime,
notified: 0,
message,
})
.returning();
await db
.update(schema.priceAlerts)
.set({
state: "triggered",
lastPrice: price,
lastCheckedAt: checkedAt,
lastTriggeredAt: checkedAt,
updatedAt: checkedAt,
})
.where(eq(schema.priceAlerts.id, alert.id));
const ev = inserted[0];
if (ev) {
newEvents.push({
id: ev.id,
alertId: ev.alertId,
symbol: ev.symbol,
name: ev.name,
label: ev.label,
direction: ev.direction,
price: ev.price,
targetPrice: ev.targetPrice,
tradeDate: ev.tradeDate,
tradeTime: ev.tradeTime,
notified: false,
message: ev.message,
createdAt: ev.createdAt.toISOString(),
});
}
} else if (
alert.state === "triggered" &&
alertRecovered(alert.direction, price, target)
) {
await db
.update(schema.priceAlerts)
.set({
state: "armed",
lastPrice: price,
lastCheckedAt: checkedAt,
updatedAt: checkedAt,
})
.where(eq(schema.priceAlerts.id, alert.id));
rearmed += 1;
} else {
await db
.update(schema.priceAlerts)
.set({ lastPrice: price, lastCheckedAt: checkedAt})
.where(eq(schema.priceAlerts.id, alert.id));
}
}
if (newEvents.length > 0 && opts.notify!== false) {
const lines = newEvents.map((e) => `・${e.message}`).join("\n");
try {
const sent = await dispatchAgentNotification(
`我的台股 Space 的到價提醒剛剛觸發，請立即主動轉達給使用者（繁體中文，簡短）：\n${lines}\n說明這是價格到達使用者自設提醒價的通知，附上報價日期時間與來源（訊息內已標明證交所 MIS 或 Yahoo Finance），明確標示非投資建議，不要給買賣建議、不要建議加碼或停損。同一觸發不會重複通知。`,
{ dedupeKey: `price-alert-${newEvents.map((e) => e.id).join("-")}`},
);
if (sent.ok) {
for (const e of newEvents) {
e.notified = true;
await db
.update(schema.priceAlertEvents)
.set({ notified: 1})
.where(eq(schema.priceAlertEvents.id, e.id));
}
}
} catch {
// Notification dispatch failed: the event stays recorded with
// notified = 0 and visible on the AI研判 page; never re-fire.
}
}
ctx.invalidateQueries();
return {
ok: refresh.ok,
message:
newEvents.length > 0
? `觸發 ${newEvents.length} 則到價提醒`
: `已檢查 ${checked} 則提醒，無新觸發${refresh.ok? "": `（報價更新失敗：${refresh.message}，以已存報價判斷）`}`,
checked,
triggered: newEvents,
rearmed,
quoteDate,
};
}

// ---------------------------------------------------------------------------
// 自我檢討：預測帳本寫入 / 評分 / 統計 / 調整提案
// ---------------------------------------------------------------------------

async function writeAiPredictionLedger(
  ctx: Ctx,
  signals: AiSignalsOut,
): Promise<{ written: number; skipped: number; note: string }> {
  const now = taipeiNowParts();
  if (now.dow < 1 || now.dow > 5) {
    return { written: 0, skipped: 0, note: "週末非交易日，未寫入預測帳本" };
  }
  if (now.minutes >= 9 * 60) {
    return {
      written: 0,
      skipped: 0,
      note: "已開盤（09:00 後），為避免事後諸葛未寫入今日預測帳本",
    };
  }
  if (signals.asOf > now.today) {
    return {
      written: 0,
      skipped: 0,
      note: `跡象基準日 ${signals.asOf} 異常（晚於今日），未寫入預測帳本`,
    };
  }
  // Pre-open, MIS already stamps quotes with today's date carrying
  // the previous close, so signals.asOf == today is the normal
  // 08:00 state — the base close is still the last completed
  // session's. Label that session from the index history.
  let baseDateLabel = signals.asOf;
  if (signals.asOf >= now.today) {
    try {
      const history = (await loadSharedMarketSnapshot()).indexHistory;
      const lastCompleted = [...history]
        .reverse()
        .find((d) => d.date < now.today);
      if (lastCompleted) baseDateLabel = lastCompleted.date;
    } catch {
      // Keep signals.asOf as the label; the base price is unchanged.
    }
  }
  const db = ctx.db<typeof schema>();
  let written = 0;
  let skipped = 0;
  for (const row of signals.rows) {
    if (row.composite == null || row.confidence == null || row.price == null) {
      skipped += 1;
      continue;
    }
    const factors: Record<string, number | null> = {};
    for (const f of row.factors) factors[f.key] = f.score;
    const inserted = await db
      .insert(schema.aiPredictionLedger)
      .values({
        targetDate: now.today,
        symbol: row.symbol,
        name: row.name,
        direction:
          row.direction === "insufficient" ? "flat" : row.direction,
        composite: row.composite,
        confidence: row.confidence,
        baseClose: row.price,
        baseDate:
          row.priceDate && row.priceDate < now.today
            ? row.priceDate
            : baseDateLabel,
        expectedLow: row.expectedLow,
        expectedHigh: row.expectedHigh,
        support: row.support,
        resistance: row.resistance,
        stopRef: row.stopRef,
        invalidation: row.invalidation,
        factorsJson: JSON.stringify(factors),
        weightsJson: JSON.stringify(signals.model.weights),
        modelVersion: signals.model.version,
      })
      .onConflictDoNothing()
      .returning({ id: schema.aiPredictionLedger.id });
    if (inserted.length > 0) written += 1;
    else skipped += 1;
  }
  return {
    written,
    skipped,
    note:
      written > 0
        ? `已寫入 ${written} 筆盤前預測（目標日 ${now.today}，寫入後不可修改）`
        : `今日預測帳本已存在或資料不足（略過 ${skipped} 檔），未重複寫入`,
  };
}

function aiOutcomeOf(
  direction: "up" | "down" | "flat",
  changePct: number,
): "hit" | "miss" | "flat_actual" {
  if (Math.abs(changePct) <= 0.3) {
    return direction === "flat" ? "hit" : "flat_actual";
  }
  if (direction === "flat") return "miss";
  return (direction === "up") === (changePct > 0) ? "hit" : "miss";
}

// Daily closes per symbol from stored quote snapshots (final close
// of each session is kept by the prune) filled by twse_daily_bars.
async function loadAiCloseSeries(
  ctx: Ctx,
  fromDate: string,
): Promise<Map<string, Array<{ date: string; close: number }>>> {
  const db = ctx.db<typeof schema>();
  const symbols = WATCHLIST_STOCKS.map((s) => s.symbol);
  const [quoteRows, barRows] = await Promise.all([
    db
      .select()
      .from(schema.quoteSnapshots)
      .where(
        and(
          inArray(schema.quoteSnapshots.symbol, symbols),
          gte(schema.quoteSnapshots.tradeDate, fromDate),
          isNotNull(schema.quoteSnapshots.latest),
        ),
      )
      .orderBy(asc(schema.quoteSnapshots.id)),
    db
      .select()
      .from(schema.twseDailyBars)
      .where(
        and(
          inArray(schema.twseDailyBars.code, symbols),
          gte(schema.twseDailyBars.date, fromDate),
        ),
      ),
  ]);
  const bySymbol = new Map<string, Map<string, number>>();
  const put = (symbol: string, date: string, close: number) => {
    if (!date) return;
    const m = bySymbol.get(symbol) ?? new Map<string, number>();
    m.set(date, close);
    bySymbol.set(symbol, m);
  };
  for (const r of barRows) put(r.code, r.date, r.close);
  // Quote snapshots are newer evidence for the same session (the
  // final MIS close); later rows overwrite earlier intraday ones.
  for (const r of quoteRows) {
    if (r.latest != null) put(r.symbol, r.tradeDate, r.latest);
  }
  const out = new Map<string, Array<{ date: string; close: number }>>();
  for (const [symbol, m] of bySymbol) {
    out.set(
      symbol,
      [...m.entries()]
        .map(([date, close]) => ({ date, close }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    );
  }
  return out;
}

export async function gradeAiPredictions(
  ctx: Ctx,
): Promise<{ graded: number; updated: number; note: string }> {
  const db = ctx.db<typeof schema>();
  const ledger = await db
    .select()
    .from(schema.aiPredictionLedger)
    .orderBy(asc(schema.aiPredictionLedger.targetDate));
  if (ledger.length === 0) {
    return { graded: 0, updated: 0, note: "預測帳本尚無紀錄" };
  }
  const now = taipeiNowParts();
  const firstTarget = ledger[0]?.targetDate ?? now.today;
  const series = await loadAiCloseSeries(
    ctx,
    isoAddDays(firstTarget, -7),
  );
  const existingGrades = await db.select().from(schema.aiPredictionGrades);
  const gradeByLedger = new Map(existingGrades.map((g) => [g.ledgerId, g]));
  const sessionFinal = (date: string) =>
    date < now.today || (date === now.today && now.minutes >= 13 * 60 + 35);
  let graded = 0;
  let updated = 0;
  // Pending rows split by why they cannot be graded yet, so a
  // no-op grading run explains itself instead of looking broken:
  // target session not closed yet vs closed but close data absent.
  let pendingNotClosed = 0;
  let pendingNoClose = 0;
  let earliestPendingTarget: string | null = null;
  for (const row of ledger) {
    const closes = series.get(row.symbol) ?? [];
    const at = (offset: number) => {
      const idx = closes.findIndex((c) => c.date === row.targetDate);
      if (idx < 0) return null;
      const c = closes[idx + offset];
      if (!c || !sessionFinal(c.date)) return null;
      return c;
    };
    const actual = sessionFinal(row.targetDate) ? at(0) : null;
    if (!actual) {
      if (!gradeByLedger.has(row.id)) {
        if (sessionFinal(row.targetDate)) pendingNoClose += 1;
        else pendingNotClosed += 1;
        if (
          earliestPendingTarget == null ||
          row.targetDate < earliestPendingTarget
        ) {
          earliestPendingTarget = row.targetDate;
        }
      }
      continue;
    }
    const changePct = round2((actual.close / row.baseClose - 1) * 100);
    const t1 = at(1);
    const t5 = at(5);
    const t1Pct =
      t1 != null ? round2((t1.close / row.baseClose - 1) * 100) : null;
    const t5Pct =
      t5 != null ? round2((t5.close / row.baseClose - 1) * 100) : null;
    const values = {
      ledgerId: row.id,
      actualClose: actual.close,
      actualChangePct: changePct,
      outcome: aiOutcomeOf(row.direction, changePct),
      rangeHit:
        row.expectedLow != null && row.expectedHigh != null
          ? actual.close >= row.expectedLow &&
            actual.close <= row.expectedHigh
            ? 1
            : 0
          : null,
      t1Close: t1?.close ?? null,
      t1ChangePct: t1Pct,
      t1Outcome: t1Pct != null ? aiOutcomeOf(row.direction, t1Pct) : null,
      t5Close: t5?.close ?? null,
      t5ChangePct: t5Pct,
      t5Outcome: t5Pct != null ? aiOutcomeOf(row.direction, t5Pct) : null,
      updatedAt: new Date(),
    };
    const existing = gradeByLedger.get(row.id);
    if (!existing) {
      await db
        .insert(schema.aiPredictionGrades)
        .values({ ...values, gradedAt: new Date() })
        .onConflictDoNothing();
      graded += 1;
    } else if (
      existing.t1Close !== values.t1Close ||
      existing.t5Close !== values.t5Close ||
      existing.actualClose !== values.actualClose
    ) {
      await db
        .update(schema.aiPredictionGrades)
        .set(values)
        .where(eq(schema.aiPredictionGrades.ledgerId, row.id));
      updated += 1;
    }
  }
  await maybeCreateAiProposals(ctx);
  if (graded === 0 && updated === 0) {
    const pending = pendingNotClosed + pendingNoClose;
    if (pendingNotClosed > 0 && pendingNoClose === 0) {
      return {
        graded,
        updated,
        note: `尚無已收盤的目標日，0 筆可評分（${pending} 筆待評分，目標日 ${earliestPendingTarget ?? now.today}，預計 ${earliestPendingTarget ?? now.today} 15:00 盤後復盤後評分；不以盤中價補評）`,
      };
    }
    if (pendingNoClose > 0) {
      return {
        graded,
        updated,
        note: `目標日已收盤但收盤資料尚未齊備，0 筆可評分（${pending} 筆待評分，目標日 ${earliestPendingTarget ?? now.today}；不以盤中價或預估價補評）`,
      };
    }
    const followUpPending = existingGrades.some(
      (g) => g.t1Outcome == null || g.t5Outcome == null,
    );
    return {
      graded,
      updated,
      note: followUpPending
        ? "目前無新增可評分紀錄，0 筆可評分（T+1／T+5 待後續交易日收盤後補齊）"
        : "目前無新增可評分紀錄，0 筆可評分",
    };
  }
  return {
    graded,
    updated,
    note: `預測評分完成：新評分 ${graded} 筆、補齊 T+1／T+5 ${updated} 筆（方向命中需幅度 >0.3%）`,
  };
}

type AiLedgerStats = {
  sessions: number;
  predictions: number;
  graded: number;
  pending: number;
  pendingNote: string;
  hit: number;
  miss: number;
  flatActual: number;
  hitRate: number | null;
  rangeHitRate: number | null;
  rangeGraded: number;
  t1HitRate: number | null;
  t5HitRate: number | null;
  rolling20: { sessions: number; hitRate: number | null; graded: number };
  rolling60: { sessions: number; hitRate: number | null; graded: number };
  calibration: Array<{
    bucket: string;
    n: number;
    avgConfidence: number | null;
    hitRate: number | null;
  }>;
  byDirection: Array<{
    direction: string;
    n: number;
    hitRate: number | null;
  }>;
};

const aiLedgerStatsOut = z.object({
  sessions: z.number(),
  predictions: z.number(),
  graded: z.number(),
  // Defaults keep judgment payloads stored before these fields
  // existed parseable (they carry a stats snapshot).
  pending: z.number().default(0),
  pendingNote: z.string().default(""),
  hit: z.number(),
  miss: z.number(),
  flatActual: z.number(),
  hitRate: z.number().nullable(),
  rangeHitRate: z.number().nullable(),
  rangeGraded: z.number(),
  t1HitRate: z.number().nullable(),
  t5HitRate: z.number().nullable(),
  rolling20: z.object({
    sessions: z.number(),
    hitRate: z.number().nullable(),
    graded: z.number(),
  }),
  rolling60: z.object({
    sessions: z.number(),
    hitRate: z.number().nullable(),
    graded: z.number(),
  }),
  calibration: z.array(
    z.object({
      bucket: z.string(),
      n: z.number(),
      avgConfidence: z.number().nullable(),
      hitRate: z.number().nullable(),
    }),
  ),
  byDirection: z.array(
    z.object({
      direction: z.string(),
      n: z.number(),
      hitRate: z.number().nullable(),
    }),
  ),
});

async function loadAiLedgerStats(ctx: Ctx): Promise<AiLedgerStats> {
  const db = ctx.db<typeof schema>();
  const [ledger, grades] = await Promise.all([
    db.select().from(schema.aiPredictionLedger),
    db.select().from(schema.aiPredictionGrades),
  ]);
  const gradeByLedger = new Map(grades.map((g) => [g.ledgerId, g]));
  const joined = ledger
    .map((row) => ({ row, grade: gradeByLedger.get(row.id) ?? null }))
    .filter((x) => x.grade?.outcome != null);
  const sessions = [...new Set(ledger.map((r) => r.targetDate))].sort();
  const hitRateOf = (
    items: typeof joined,
    pick: (g: NonNullable<(typeof joined)[number]["grade"]>) =>
      | "hit"
      | "miss"
      | "flat_actual"
      | null,
  ): number | null => {
    let hit = 0;
    let miss = 0;
    for (const x of items) {
      if (!x.grade) continue;
      const o = pick(x.grade);
      if (o === "hit") hit += 1;
      else if (o === "miss") miss += 1;
    }
    return hit + miss > 0 ? round2((hit / (hit + miss)) * 100) : null;
  };
  const rolling = (n: number) => {
    const dates = new Set(sessions.slice(-n));
    const items = joined.filter((x) => dates.has(x.row.targetDate));
    return {
      sessions: dates.size,
      hitRate: hitRateOf(items, (g) => g.outcome),
      graded: items.length,
    };
  };
  const buckets: Array<{ bucket: string; min: number; max: number }> = [
    { bucket: "信心 <55", min: 0, max: 55 },
    { bucket: "信心 55–64", min: 55, max: 65 },
    { bucket: "信心 65–74", min: 65, max: 75 },
    { bucket: "信心 75+", min: 75, max: 101 },
  ];
  const calibration = buckets.map((b) => {
    const items = joined.filter(
      (x) => x.row.confidence >= b.min && x.row.confidence < b.max,
    );
    return {
      bucket: b.bucket,
      n: items.length,
      avgConfidence:
        items.length > 0
          ? round2(
              items.reduce((s, x) => s + x.row.confidence, 0) / items.length,
            )
          : null,
      hitRate: hitRateOf(items, (g) => g.outcome),
    };
  });
  const byDirection = (["up", "down", "flat"] as const).map((d) => {
    const items = joined.filter((x) => x.row.direction === d);
    return {
      direction: d,
      n: items.length,
      hitRate: hitRateOf(items, (g) => g.outcome),
    };
  });
  const rangeItems = joined.filter((x) => x.grade?.rangeHit != null);
  // Pending = written pre-market, not yet graded. The note states
  // this plainly above the stats so null hit rates read as
  // "awaiting the close", not as a malfunction. Nothing here is
  // estimated: grading still waits for final closes (15:00
  // post-market review), and T+5 waits five more sessions.
  const pendingRows = ledger.filter(
    (r) => gradeByLedger.get(r.id)?.outcome == null,
  );
  const pendingDates = [
    ...new Set(pendingRows.map((r) => r.targetDate)),
  ].sort();
  const earliestPending = pendingDates[0] ?? null;
  const latestPending = pendingDates[pendingDates.length - 1] ?? null;
  const t5HitRate = hitRateOf(joined, (g) => g.t5Outcome);
  let pendingNote = "";
  if (pendingRows.length > 0 && earliestPending != null) {
    const now = taipeiNowParts();
    const targetLabel =
      latestPending != null && latestPending !== earliestPending
        ? `目標日 ${earliestPending}～${latestPending}`
        : `目標日 ${earliestPending}`;
    const timing =
      earliestPending > now.today ||
      (earliestPending === now.today && now.minutes < 15 * 60)
        ? `${joined.length === 0 ? "首次" : "下次"}評分預計 ${earliestPending} 15:00 盤後復盤後`
        : "目標日已收盤，待收盤資料齊備後於盤後復盤評分（不以盤中價補評）";
    const t5Note =
      t5HitRate == null
        ? earliestPending >= now.today
          ? "；T+5 需再等 5 個交易日"
          : "；T+5 需目標日後滿 5 個交易日收盤才評分"
        : "";
    pendingNote = `${pendingRows.length} 筆待評分・${targetLabel}・${timing}${t5Note}`;
  }
  return {
    sessions: sessions.length,
    predictions: ledger.length,
    graded: joined.length,
    pending: pendingRows.length,
    pendingNote,
    hit: joined.filter((x) => x.grade?.outcome === "hit").length,
    miss: joined.filter((x) => x.grade?.outcome === "miss").length,
    flatActual: joined.filter((x) => x.grade?.outcome === "flat_actual")
      .length,
    hitRate: hitRateOf(joined, (g) => g.outcome),
    rangeHitRate:
      rangeItems.length > 0
        ? round2(
            (rangeItems.filter((x) => x.grade?.rangeHit === 1).length /
              rangeItems.length) *
              100,
          )
        : null,
    rangeGraded: rangeItems.length,
    t1HitRate: hitRateOf(joined, (g) => g.t1Outcome),
    t5HitRate,
    rolling20: rolling(20),
    rolling60: rolling(60),
    calibration,
    byDirection,
  };
}

// Systematic-bias proposals. Rules are disclosed and conservative:
// at least 20 graded sessions before anything is proposed, one
// pending proposal per parameter, and a rejected parameter is not
// re-proposed for 14 days. Approval is the only path to applying.
async function maybeCreateAiProposals(ctx: Ctx): Promise<number> {
  const stats = await loadAiLedgerStats(ctx);
  if (stats.rolling20.sessions < 20 || stats.graded < 200) return 0;
  const state = await loadAiModelState(ctx);
  const db = ctx.db<typeof schema>();
  const existing = await db.select().from(schema.aiAdjustmentProposals);
  const blocked = new Set<string>();
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  for (const p of existing) {
    if (p.status === "pending") blocked.add(p.paramKey);
    if (
      p.status === "rejected" &&
      p.decidedAt != null &&
      p.decidedAt.getTime() > cutoff
    ) {
      blocked.add(p.paramKey);
    }
  }
  let created = 0;
  const propose = async (
    paramKey: string,
    title: string,
    evidence: string,
    fromValue: string,
    toValue: string,
    payload: Record<string, unknown>,
  ) => {
    if (blocked.has(paramKey)) return;
    await db.insert(schema.aiAdjustmentProposals).values({
      paramKey,
      title,
      evidence,
      fromValue,
      toValue,
      payloadJson: JSON.stringify(payload),
    });
    created += 1;
  };
  if (stats.rolling20.hitRate != null && stats.rolling20.hitRate < 45) {
    await propose(
      "thresholds",
      "方向門檻放寬（更多中性、少做方向判斷）",
      `近 20 個交易日方向命中率 ${stats.rolling20.hitRate}%（已評分 ${stats.rolling20.graded} 筆，命中需幅度 >0.3%），低於 45% 系統性偏差門檻。`,
      `偏多 ≥${state.upThreshold}／偏空 ≤${state.downThreshold}`,
      `偏多 ≥${state.upThreshold + 3}／偏空 ≤${state.downThreshold - 3}`,
      {
        upThreshold: state.upThreshold + 3,
        downThreshold: state.downThreshold - 3,
      },
    );
  }
  const highConf = stats.calibration[3];
  if (
    highConf &&
    highConf.n >= 50 &&
    highConf.hitRate != null &&
    highConf.avgConfidence != null &&
    highConf.hitRate < highConf.avgConfidence - 15
  ) {
    await propose(
      "confidence_cap",
      "信心度上限下修（高信心預測過度自信）",
      `信心 75+ 預測 ${highConf.n} 筆，平均信心 ${highConf.avgConfidence}% 但實際命中率僅 ${highConf.hitRate}%，校準落差超過 15 個百分點。`,
      `信心上限 ${state.confidenceCap}`,
      `信心上限 ${Math.max(60, state.confidenceCap - 10)}`,
      { confidenceCap: Math.max(60, state.confidenceCap - 10) },
    );
  }
  if (
    stats.rangeHitRate != null &&
    stats.rangeHitRate < 40 &&
    stats.rangeGraded >= 200
  ) {
    await propose(
      "range_k",
      "預期區間放寬（區間命中率過低）",
      `預期區間命中率 ${stats.rangeHitRate}%（已評分 ${stats.rangeGraded} 筆），低於 40% 門檻，區間寬度不足以涵蓋日常波動。`,
      `區間半寬 ${state.rangeK}×ATR`,
      `區間半寬 ${Math.min(2, round2(state.rangeK + 0.3))}×ATR`,
      { rangeK: Math.min(2, round2(state.rangeK + 0.3)) },
    );
  }
  return created;
}

const aiProposalOut = z.object({
  id: z.number(),
  paramKey: z.string(),
  title: z.string(),
  evidence: z.string(),
  fromValue: z.string(),
  toValue: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});

const aiLedgerRowOut = z.object({
  id: z.number(),
  targetDate: z.string(),
  symbol: z.string(),
  name: z.string(),
  direction: z.enum(["up", "down", "flat"]),
  composite: z.number().nullable(),
  confidence: z.number(),
  baseClose: z.number(),
  baseDate: z.string(),
  expectedLow: z.number().nullable(),
  expectedHigh: z.number().nullable(),
  support: z.number().nullable(),
  resistance: z.number().nullable(),
  stopRef: z.number().nullable(),
  invalidation: z.string(),
  factors: z.record(z.string(), z.number().nullable()),
  modelVersion: z.number(),
  createdAt: z.string(),
  actualClose: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["hit", "miss", "flat_actual"]).nullable(),
  rangeHit: z.boolean().nullable(),
  t1ChangePct: z.number().nullable(),
  t1Outcome: z.enum(["hit", "miss", "flat_actual"]).nullable(),
  t5ChangePct: z.number().nullable(),
  t5Outcome: z.enum(["hit", "miss", "flat_actual"]).nullable(),
});

export const aiLedgerResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  model: aiModelStateOut,
  stats: aiLedgerStatsOut,
  proposals: z.array(aiProposalOut),
  rows: z.array(aiLedgerRowOut),
});

export async function loadAiLedger(ctx: Ctx): Promise<z.infer<typeof aiLedgerResponse>> {
  const db = ctx.db<typeof schema>();
  const [state, stats, proposalRows, ledgerRows, gradeRows] =
    await Promise.all([
      loadAiModelState(ctx),
      loadAiLedgerStats(ctx),
      db
        .select()
        .from(schema.aiAdjustmentProposals)
        .orderBy(desc(schema.aiAdjustmentProposals.id))
        .limit(20),
      db
        .select()
        .from(schema.aiPredictionLedger)
        .orderBy(
          desc(schema.aiPredictionLedger.targetDate),
          asc(schema.aiPredictionLedger.symbol),
        )
        .limit(300),
      db.select().from(schema.aiPredictionGrades),
    ]);
  const gradeByLedger = new Map(gradeRows.map((g) => [g.ledgerId, g]));
  return {
    ok: true,
    message:
      stats.predictions > 0
        ? `預測帳本 ${stats.predictions} 筆（${stats.sessions} 個目標日），已評分 ${stats.graded} 筆`
        : "預測帳本尚無紀錄；盤前研判（平日 08:00）會在開盤前逐筆寫入",
    model: aiModelStateToOut(state),
    stats,
    proposals: proposalRows.map((p) => ({
      id: p.id,
      paramKey: p.paramKey,
      title: p.title,
      evidence: p.evidence,
      fromValue: p.fromValue,
      toValue: p.toValue,
      status: p.status,
      createdAt: p.createdAt.toISOString(),
      decidedAt: p.decidedAt?.toISOString() ?? null,
    })),
    rows: ledgerRows.map((r) => {
      const g = gradeByLedger.get(r.id);
      let factors: Record<string, number | null> = {};
      try {
        factors = JSON.parse(r.factorsJson) as Record<
          string,
          number | null
        >;
      } catch {
        factors = {};
      }
      return {
        id: r.id,
        targetDate: r.targetDate,
        symbol: r.symbol,
        name: r.name,
        direction: r.direction,
        composite: r.composite,
        confidence: r.confidence,
        baseClose: r.baseClose,
        baseDate: r.baseDate,
        expectedLow: r.expectedLow,
        expectedHigh: r.expectedHigh,
        support: r.support,
        resistance: r.resistance,
        stopRef: r.stopRef,
        invalidation: r.invalidation,
        factors,
        modelVersion: r.modelVersion,
        createdAt: r.createdAt.toISOString(),
        actualClose: g?.actualClose ?? null,
        actualChangePct: g?.actualChangePct ?? null,
        outcome: g?.outcome ?? null,
        rangeHit: g?.rangeHit == null ? null : g.rangeHit === 1,
        t1ChangePct: g?.t1ChangePct ?? null,
        t1Outcome: g?.t1Outcome ?? null,
        t5ChangePct: g?.t5ChangePct ?? null,
        t5Outcome: g?.t5Outcome ?? null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// 每日 AI 綜合研判（盤前 / 盤後 / 週五準確率週報）
// ---------------------------------------------------------------------------

const aiJudgmentTileOut = z.object({
  key: z.string(),
  label: z.string(),
  value: z.number().nullable(),
  changePct: z.number().nullable(),
  date: z.string(),
  source: z.string(),
  note: z.string(),
});

const aiJudgmentPayloadOut = z.object({
  phase: z.enum(["pre", "post", "weekly"]),
  date: z.string(),
  aiOk: z.boolean(),
  tiles: z.array(aiJudgmentTileOut),
  marketEvidence: z.array(z.string()),
  news: z.array(
    z.object({
      date: z.string(),
      code: z.string(),
      name: z.string(),
      subject: z.string(),
    }),
  ),
  signalsAsOf: z.string(),
  watchLevels: z.array(aiSignalRowOut),
  ledgerNote: z.string(),
  stats: aiLedgerStatsOut.nullable(),
  alertEvents: z.array(priceAlertEventOut),
  facts: z.array(z.string()),
  sources: z.array(z.string()),
  // Why the AI summary is absent (empty when aiOk) — same
  // transparency discipline as the 日報 failure log.
  aiNote: z.string().optional(),
});

type AiJudgmentPayload = z.infer<typeof aiJudgmentPayloadOut>;

const aiJudgmentOut = z.object({
  date: z.string(),
  phase: z.enum(["pre", "post", "weekly"]),
  headline: z.string(),
  summary: z.string(),
  aiOk: z.boolean(),
  generatedAt: z.string(),
  payload: aiJudgmentPayloadOut,
});

export const aiJudgmentsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  list: z.array(
    z.object({
      date: z.string(),
      phase: z.enum(["pre", "post", "weekly"]),
      headline: z.string(),
      generatedAt: z.string(),
    }),
  ),
  selected: aiJudgmentOut.nullable(),
  model: aiModelStateOut,
});

async function fetchWatchlistNews(): Promise<
  Array<{ date: string; code: string; name: string; subject: string }>
> {
  try {
    const rows = await loadMopsAnnouncements([...NAME_BY_SYMBOL.keys()], {
      limit: 12,
    });
    return rows.map((r) => ({
      date: r.date,
      code: r.code,
      name: r.name,
      subject: r.subject,
    }));
  } catch {
    return [];
  }
}

const aiJudgmentInferenceSchema = z.object({
  headline: z.string().max(120),
  summary: z.string().max(3000),
});

let aiJudgmentInFlight = false;

export async function generateAiJudgment(
  ctx: Ctx,
  phase: "pre" | "post" | "weekly",
  opts: { notify?: boolean } = {},
): Promise<{ ok: boolean; message: string; date: string }> {
  if (aiJudgmentInFlight) {
    return {
      ok: false,
      message: "研判產生中，請稍候再試",
      date: taipeiNowParts().today,
    };
  }
  aiJudgmentInFlight = true;
  try {
    const today = taipeiNowParts().today;
    const db = ctx.db<typeof schema>();
    // 盤後 / 週報先評分，研判裡的命中率才是最新收盤的結果。
    let gradeNote = "";
    if (phase !== "pre") {
      const graded = await gradeAiPredictions(ctx).catch(() => null);
      gradeNote = graded?.note ?? "預測評分未完成（資料抓取失敗）";
    }
    const [signals, quotes, intl, fx, futures, news, stats, eventRows] =
      await Promise.all([
        computeAiSignals(ctx),
        latestQuoteBySymbol(ctx),
        loadSharedMarketSnapshot().then((m) => m.intl),
        loadSharedMarketSnapshot().then((m) => m.usdTwd),
        fetchTaifexFutures().catch(() => ({ tx: null, tsmc: null })),
        fetchWatchlistNews(),
        loadAiLedgerStats(ctx),
        db
          .select()
          .from(schema.priceAlertEvents)
          .where(eq(schema.priceAlertEvents.tradeDate, today))
          .orderBy(desc(schema.priceAlertEvents.id))
          .limit(20),
      ]);
    let ledgerNote = gradeNote;
    if (phase === "pre") {
      const written = await writeAiPredictionLedger(ctx, signals);
      ledgerNote = written.note;
    }

    const tiles: AiJudgmentPayload["tiles"] = [];
    const taiex = quotes.get("t00");
    tiles.push({
      key: "taiex",
      label: "台股加權指數",
      value: taiex?.latest ?? null,
      changePct: taiex?.changePct ?? null,
      date: taiex?.tradeDate ?? "",
      source: "證交所 MIS",
      note: taiex ? `報價時間 ${taiex.tradeTime}` : "查不到（MIS 未回傳）",
    });
    const otc = quotes.get("o00");
    tiles.push({
      key: "otc",
      label: "櫃買指數",
      value: otc?.latest ?? null,
      changePct: otc?.changePct ?? null,
      date: otc?.tradeDate ?? "",
      source: "證交所 MIS（櫃買）",
      note: otc ? `報價時間 ${otc.tradeTime}` : "查不到（MIS 未回傳）",
    });
    for (const key of ["spx", "ixic", "dji", "sox"]) {
      const d = intl.find((i) => i.def.key === key);
      const day = d?.days[d.days.length - 1];
      tiles.push({
        key,
        label: d?.def.name ?? key,
        value: day?.close ?? null,
        changePct: day?.changePct ?? null,
        date: day?.date ?? "",
        source: "Yahoo Finance",
        note: day ? "" : "查不到（Yahoo 未回傳）",
      });
    }
    tiles.push({
      key: "usdtwd",
      label: "美元兌台幣",
      value: fx?.value ?? null,
      changePct: fx?.changePct ?? null,
      date: fx?.date ?? "",
      source: "Yahoo Finance TWD=X",
      note: fx ? "匯率上升＝台幣貶值" : "查不到（Yahoo 未回傳）",
    });
    tiles.push({
      key: "txnight",
      label: "台指期夜盤",
      value: futures.tx?.nightLast ?? null,
      changePct: futures.tx?.nightPct ?? null,
      date: futures.tx?.nightEndDate ?? today,
      source: futures.tx?.nightSource ?? "夜盤行情（Yahoo 台灣站／期交所）",
      note: futures.tx
        ? `近月 ${futures.tx.month || "近一"}，較前一交易日日盤結算 ${aiFmtPct(futures.tx.nightPct, 2)}${futures.tx.nightLabel ? `，${futures.tx.nightLabel}` : ""}${futures.tx.nightQuoteTime ? `，報價時間 ${futures.tx.nightQuoteTime} 台北` : ""}${futures.tx.nightNote ? `；${futures.tx.nightNote}` : ""}`
        : "查不到（夜盤來源未回傳）",
    });

    const holdings = signals.rows.filter((r) => r.isHolding);
    const topUp = signals.rows
      .filter((r) => r.direction === "up")
      .slice(0, 5);
    const topDown = [...signals.rows]
      .filter((r) => r.direction === "down")
      .sort((a, b) => (a.composite ?? 0) - (b.composite ?? 0))
      .slice(0, 5);
    const facts: string[] = [];
    for (const t of tiles) {
      facts.push(
        `${t.label}：${t.value != null ? t.value.toLocaleString("en-US") : "查不到"}（${aiFmtPct(t.changePct, 2)}，資料日期 ${t.date || "未取得"}，來源 ${t.source}${t.note ? `，${t.note}` : ""}）`,
      );
    }
    facts.push(...signals.marketEvidence);
    facts.push(
      `五因子跡象基準日 ${signals.asOf}：偏多跡象 ${signals.rows.filter((r) => r.direction === "up").length} 檔、偏空跡象 ${signals.rows.filter((r) => r.direction === "down").length} 檔、中性 ${signals.rows.filter((r) => r.direction === "flat").length} 檔、資料不足 ${signals.rows.filter((r) => r.direction === "insufficient").length} 檔（共 ${signals.rows.length} 檔觀察名單）`,
    );
    if (topUp.length > 0) {
      facts.push(
        `偏多跡象較強：${topUp.map((r) => `${r.symbol} ${r.name} 綜合 ${r.composite}、信心 ${r.confidence}%`).join("；")}`,
      );
    }
    if (topDown.length > 0) {
      facts.push(
        `偏空跡象較強：${topDown.map((r) => `${r.symbol} ${r.name} 綜合 ${r.composite}、信心 ${r.confidence}%`).join("；")}`,
      );
    }
    if (holdings.length > 0) {
      facts.push(
        `持股跡象：${holdings.map((r) => `${r.symbol} ${r.name} ${r.direction === "up" ? "偏多" : r.direction === "down" ? "偏空" : r.direction === "flat" ? "中性" : "資料不足"}（綜合 ${r.composite ?? "資料不足"}）`).join("；")}`,
      );
    }
    if (news.length > 0) {
      facts.push(
        `觀察名單重大訊息：${news.slice(0, 6).map((n) => `[${n.code} ${n.name}] ${n.subject}（${n.date}）`).join("；")}`,
      );
    } else {
      facts.push("觀察名單重大訊息：最新一期公告中無相關項目或抓取失敗");
    }
    if (ledgerNote) facts.push(ledgerNote);
    if (stats.graded > 0) {
      facts.push(
        `預測帳本累計：已評分 ${stats.graded} 筆，方向命中率 ${stats.hitRate ?? "—"}%（命中 ${stats.hit}、未命中 ${stats.miss}、幅度不足 ${stats.flatActual}），區間命中率 ${stats.rangeHitRate ?? "—"}%，近 20 日命中率 ${stats.rolling20.hitRate ?? "—"}%`,
      );
    } else {
      facts.push("預測帳本尚無已評分紀錄，命中率待累積");
    }
    if (eventRows.length > 0) {
      facts.push(
        `今日到價提醒觸發 ${eventRows.length} 則：${eventRows.map((e) => e.message).join("；")}`,
      );
    }

    const phaseLabel =
      phase === "pre"
        ? "盤前研判"
        : phase === "post"
          ? "盤後復盤"
          : "週五準確率週報";
    let headline = `${today} ${phaseLabel}`;
    let summary = facts.join("\n");
    let aiOk = false;
    let aiNote = "";
    // Same discipline as the AI 日報： the summary interprets
    // direction and conclusions without copying figures (every
    // number lives in the tiles / facts below), and whatever
    // numbers do appear must already exist in the facts.
    for (let attempt = 0; attempt < 2 && !aiOk; attempt++) {
      try {
        const prompt = `你是「我的台股」Space 的市場研判編輯。請根據下列 ${today} ${phaseLabel}的事實，寫 headline（一句不超過 40 字，不要寫數字）與 summary（250 到 500 字，繁體中文，分段）。summary 只寫解讀與方向結論，不要抄寫點數、漲跌幅、價格、分數等具體數字（數字已在研判下方各節列出）；只能使用事實裡的事件，查不到就明說查不到。跡象是觀察標籤不是買賣建議：不得給買賣建議、買點賣點、加碼或停損指示。結尾提醒非投資建議。${attempt > 0 ? "上一次回覆未通過數字核對：這次 summary 完全不要出現阿拉伯數字。" : ""}\n\n事實：\n${facts.map((f, i) => `${i + 1}. ${f}`).join("\n")}`;
        const result = await ctx.inference.complete(prompt, {
          schema: aiJudgmentInferenceSchema,
          timeout_secs: 60,
        });
        const candidateHeadline = result.headline.trim();
        const candidateSummary = result.summary.trim();
        const adviceLike =
          /建議(買|賣|加碼|減碼)|可以買進|值得買|買點在|賣點在/.test(
            candidateSummary,
          );
        const numbersOk =
          candidateHeadline !== "" &&
          candidateSummary !== "" &&
          askAnswerNumbersOk(
            `${candidateHeadline}\n${candidateSummary}`,
            `${facts.join("\n")}\n${today} ${phaseLabel}`,
          );
        if (candidateHeadline && candidateSummary && !adviceLike && numbersOk) {
          headline = candidateHeadline;
          summary = candidateSummary;
          aiOk = true;
          aiNote = "";
        } else {
          aiNote = adviceLike
            ? "AI 總結含買賣建議字眼，已改顯示事實稿"
            : !numbersOk
              ? "AI 總結數字核對未通過（出現事實外數字），已改顯示事實稿"
              : "AI 總結為空白，已改顯示事實稿";
        }
      } catch (err) {
        aiOk = false;
        aiNote = `AI 推論失敗（${err instanceof Error ? err.message : String(err)}），已改顯示事實稿`;
      }
    }

    const payload: AiJudgmentPayload = {
      phase,
      date: today,
      aiOk,
      tiles,
      marketEvidence: signals.marketEvidence,
      news,
      signalsAsOf: signals.asOf,
      watchLevels: signals.rows,
      ledgerNote,
      stats,
      alertEvents: eventRows.map((e) => ({
        id: e.id,
        alertId: e.alertId,
        symbol: e.symbol,
        name: e.name,
        label: e.label,
        direction: e.direction,
        price: e.price,
        targetPrice: e.targetPrice,
        tradeDate: e.tradeDate,
        tradeTime: e.tradeTime,
        notified: e.notified === 1,
        message: e.message,
        createdAt: e.createdAt.toISOString(),
      })),
      facts,
      sources: [
        ...signals.sources,
        "Yahoo Finance TWD=X 匯率",
        "期交所 DailyMarketReportFut",
      ],
      aiNote,
    };
    const nowDate = new Date();
    const existing = await db
      .select()
      .from(schema.aiDailyJudgments)
      .where(
        and(
          eq(schema.aiDailyJudgments.date, today),
          eq(schema.aiDailyJudgments.phase, phase),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(schema.aiDailyJudgments)
        .set({
          headline,
          summary,
          aiOk: aiOk ? 1 : 0,
          payload: JSON.stringify(payload),
          generatedAt: nowDate,
        })
        .where(eq(schema.aiDailyJudgments.id, existing[0].id));
    } else {
      await db.insert(schema.aiDailyJudgments).values({
        date: today,
        phase,
        headline,
        summary,
        aiOk: aiOk ? 1 : 0,
        payload: JSON.stringify(payload),
        generatedAt: nowDate,
      });
    }
    const state = await loadAiModelState(ctx);
    if (opts.notify && state.judgmentNotify) {
      try {
        await dispatchAgentNotification(
          `【${phaseLabel}】我的台股 Space 已產生 ${today} ${phaseLabel}，請主動轉達給使用者（繁體中文）：\n標題：${headline}\n${summary}\n${ledgerNote ? `預測帳本：${ledgerNote}\n` : ""}完整內容在 Space 的「AI研判」頁。明確標示非投資建議，不要給買賣建議。`,
          { dedupeKey: `ai-judgment-${today}-${phase}` },
        );
      } catch {
        // Stored judgment remains readable on the page even if the
        // proactive relay could not be dispatched.
      }
    }
    ctx.invalidateQueries();
    return {
      ok: true,
      message: `${phaseLabel}已產生（${today}${aiOk ? "，AI 總結完成" : "，AI 未回應或數字核對未通過，顯示事實稿"}）`,
      date: today,
    };
  } finally {
    aiJudgmentInFlight = false;
  }
}

export async function loadAiJudgments(
  ctx: Ctx,
  phase?: "pre" | "post" | "weekly",
  date?: string,
): Promise<z.infer<typeof aiJudgmentsResponse>> {
  const db = ctx.db<typeof schema>();
  const [rows, state] = await Promise.all([
    db
      .select()
      .from(schema.aiDailyJudgments)
      .orderBy(
        desc(schema.aiDailyJudgments.date),
        desc(schema.aiDailyJudgments.generatedAt),
      )
      .limit(60),
    loadAiModelState(ctx),
  ]);
  const selectedRow =
    rows.find(
      (r) =>
        (phase == null || r.phase === phase) &&
        (date == null || r.date === date),
    ) ?? null;
  let selected: z.infer<typeof aiJudgmentOut> | null = null;
  if (selectedRow) {
    try {
      const payload = aiJudgmentPayloadOut.parse(
        JSON.parse(selectedRow.payload),
      );
      selected = {
        date: selectedRow.date,
        phase: selectedRow.phase,
        headline: selectedRow.headline,
        summary: selectedRow.summary,
        aiOk: selectedRow.aiOk === 1,
        generatedAt: selectedRow.generatedAt.toISOString(),
        payload,
      };
    } catch {
      selected = null;
    }
  }
  return {
    ok: true,
    message:
      rows.length > 0
        ? `研判紀錄 ${rows.length} 份`
        : "尚無研判紀錄；排程平日 08:00 盤前、15:00 盤後、週五 15:30 週報自動產生並主動通知",
    list: rows.map((r) => ({
      date: r.date,
      phase: r.phase,
      headline: r.headline,
      generatedAt: r.generatedAt.toISOString(),
    })),
    selected,
    model: aiModelStateToOut(state),
  };
}
