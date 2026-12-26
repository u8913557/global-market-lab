import {
  cachedDownload,
  dlGet,
  dlIsFresh,
  dlParse,
  dlPut,
  fetchJson,
  loadTaifexReportRows,
  parseNum,
  resolveTxNight,
  round2,
  type TaifexReportRow,
  type TxNightLiveResult,
  type TxNightSession,
} from "./shared-market-runtime";
import { cacheLifetime, mergeSeries, newer } from "./snapshot-cache";
import { type IndexDay, type IntlIndexData } from "./shared-model-params";
import {
  loadPutCallRatio,
  parseInstitutionalSplit,
  parseMarginDelta,
  pickFrontMonthRow,
  type SharedChips,
} from "./shared-prediction-engine";
import {
  crossCheckTxNightBase,
  fetchTxNightLiveDetailed,
  makeTxNightSession,
  txNightFromReportRow,
} from "./market-night-futures";
import { fetchIndexHistory } from "./market-index-history";
import { fetchIntlIndices } from "./market-international-quotes";
import { fetchUsdTwd } from "./market-exchange-rate";

// Shared chips snapshot for the two forecast paths that read the
// same three public sources: computePredictionPreview (gp model)
// and computeLstmForecast. Values are returned UNROUNDED — each
// caller rounds only at its own display layer (preview probability
// adjustments are computed from the unrounded values; the LSTM
// prompt/detail rounds foreignTrustYi to 0.1 億, marginDeltaLots to
// whole lots, nightPct to 2 decimals). A failed/unusable leg is
// null, never a throw or a default: preview turns null into a
// 資料未取得 signal with adjustment 0, LSTM keeps null in its
// prompt. The TX night leg goes through the shared night-session
// resolution layer (Yahoo Taiwan WTX& live night quote primary
// since 2026-12-22, TAIFEX MIS backup, report 盤後 row settled
// fallback with its own correctly-paired Change, stale sessions
// null — 2026-12-16 fix); its report fallback keeps the
// callers' original front-month pick (highest 一般-session
// volume, spread months NOT excluded). nightMonth/nightLast/
// nightDate (the session interval label) ride along for the
// preview signal's display text; they are non-null exactly when
// nightPct is. nightSource/nightQuoteTime/nightNote state where
// the quote came from, when it was stamped, and why a fallback
// is in use (or why the leg is missing).
type ChipsSnapshot = {
  foreignTrustYi: number | null;
  marginDeltaLots: number | null;
  nightPct: number | null;
  nightMonth: string | null;
  nightLast: number | null;
  nightDate: string | null;
  nightSource: string | null;
  nightQuoteTime: string | null;
  nightNote: string | null;
};

// Shared latest-snapshot downloads, stored in download_cache and
// rechecked at most every 30 minutes (2026-12-23 入庫）: BFI82U
// 三大法人買賣金額 (chips snapshot + war-room split) and MI_MARGN
// 融資餘額 (chips snapshot + margin boards) each download once.
async function loadBfi82u(): Promise<{ date?: string; data?: string[][] }> {
  const { value } = await cachedDownload(
    "bfi82u:latest",
    "bfi82u",
    "證交所 BFI82U",
    30 * 60 * 1000,
    async () =>
      (await fetchJson(
        "https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json",
        15000,
      )) as { date?: string; data?: string[][] },
    (v) => {
      const raw = v.date ?? "";
      return raw.length === 8
        ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
        : null;
    },
  );
  return value;
}

export async function loadMiMargnLatest(): Promise<Array<Record<string, string>>> {
  const { value } = await cachedDownload(
    "mi-margn:latest",
    "mi_margn",
    "證交所 MI_MARGN",
    30 * 60 * 1000,
    async () =>
      (await fetchJson(
        "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
        25000,
      )) as Array<Record<string, string>>,
  );
  return value;
}

// ---------------------------------------------------------------------------
// 共用市場快照 (shared market snapshot, 2026-12-24 user direction:
// 「各模組應該要共用同一份市場資料，而不是自己有自己的玩法」).
//
// Before this layer the same current-market legs were re-derived by
// every module with its own cache age, front-month pick, stale
// policy and nulling rule, so at one moment the 日報 tile could read
// 無資料， the 作戰室 panel the previous night, 方法1 資料不足 and the
// 開盤前預估 a live quote — all from the same sources. The legs that
// describe the CURRENT market state now resolve exactly once into
// one snapshot, stored as one download_cache row
// (shared-market:latest, 60 s window) so separate action processes
// read the same copy, not just one process's memory:
//
//   - 加權指數歷史 (FMTQIK 7-month series + latest close/asOf)
//   - 台指期 TX / 台積電期貨 CDF 日盤 + 夜盤 + 已結算夜盤對照
//     (one front-month rule: highest 一般-session volume, spread
//     months excluded — 方法1's chips leg previously kept spread
//     months; one stale judgement from makeTxNightSession; the
//     night value is always carried with its stale flag for
//     display, and `nightUsable` is the single gate scoring
//     consumers （方法1/開盤前預估/AI) check instead of each module
//     nulling the value its own way)
//   - 籌碼： 三大法人拆分 (BFI82U, one parser — the chips leg used
//     to return 0 when no rows parsed, the war-room split null),
//     融資增減 (MI_MARGN), 選擇權 P/C 比 (PutCallRatio)
//   - 國際指數 (the fetchIntlIndices series) + 美元兌台幣
//
// Consumers: 方法1試算/鎖定 (preview + chips + intl + P/C),
// 方法3/4/5 intl votes, 開盤前預估， 作戰室面板+籌碼面， 日報產生，
// AI五因子/每日研判， 國際指數卡， 道氏相互驗證最新收盤 overlay.
// Module result caches that embed these legs (preview, war room)
// key on the snapshot fingerprint, so a new night quote / intl
// session invalidates them instead of serving a 30/5-minute-old
// copy beside a fresh panel.
//
// Boundaries (specialized series, same underlying stores, not this
// snapshot): long index windows (14/16/25 months for 方法6/轉折通道/
// 道氏）, intraday minute bars （分時/開盤法/作戰室劇本）, per-stock
// daily bars and whole-market closing tables （廣度/板塊/排行）,
// live watchlist quotes (quote_snapshots + quoteHealth, already one
// DB copy), ETF NAV, five-level books. Those keep their own
// session/freshness rules because their data shape and trading
// gates differ; the DATA-PLAN inventory lists each one.
// ---------------------------------------------------------------------------

const SHARED_MARKET_TTL_MS = cacheLifetime(false);

type SharedFuturesDay = {
  open: number | null;
  high: number | null;
  low: number | null;
  last: number | null;
  volume: number | null;
  settle: number | null;
  change: number | null;
  changePct: number | null;
};

export type SharedFuturesLeg = {
  contract: string;
  // Front month (report pick); the night session may carry its own
  // month (MIS) or none (Yahoo WTX& 近一）.
  month: string;
  reportDate: string | null;
  day: SharedFuturesDay | null;
  night: TxNightSession | null;
  nightSettled: TxNightSession | null;
  // Single scoring gate: a night leg may be scored only when it is
  // the latest session and its change pairs against the previous
  // day settlement. Display always shows the value + stale flag.
  nightUsable: boolean;
  nightNote: string | null;
  reportError: string | null;
};

export type SharedMarketSnapshot = {
  snapshotAt: string;
  fingerprint: string;
  indexHistory: IndexDay[];
  indexAsOf: string | null;
  intl: IntlIndexData[];
  tx: SharedFuturesLeg;
  tsmc: SharedFuturesLeg;
  chips: SharedChips;
  usdTwd: { value: number; changePct: number; date: string } | null;
  errors: string[];
};

function finalizeFuturesLeg(leg: SharedFuturesLeg): SharedFuturesLeg {
  const night = leg.night;
  const nightUsable =
    night != null && !night.stale && night.changePct != null;
  const nightNote = nightUsable
    ? night.fallbackNote
    : night
      ? night.stale
        ? `${night.freshnessNote}${night.fallbackNote ? `；${night.fallbackNote}` : ""}`
        : (night.fallbackNote ??
          "夜盤漲跌幅配對不到前一交易日結算價，留空不硬算")
      : leg.nightNote;
  return { ...leg, nightUsable, nightNote };
}

function buildFuturesLeg(
  contract: string,
  rows: TaifexReportRow[] | null,
  reportError: string | null,
  liveResult: TxNightLiveResult,
): SharedFuturesLeg {
  const front = rows ? pickFrontMonthRow(rows, contract) : undefined;
  const month = front?.["ContractMonth(Week)"] ?? "";
  const rawDate = front?.Date ?? "";
  const reportDate =
    rawDate.length === 8
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : null;
  const nightRow =
    rows && month
      ? rows.find(
          (r) =>
            r.Contract === contract &&
            r.TradingSession === "盤後" &&
            r["ContractMonth(Week)"] === month,
        )
      : undefined;
  const reportNight = txNightFromReportRow(
    nightRow,
    month,
    reportDate ?? "",
  );
  const dayLast = parseNum(front?.Last);
  const dayChange = parseNum(front?.Change);
  const dayBase =
    dayLast != null && dayChange != null ? dayLast - dayChange : null;
  const day: SharedFuturesDay | null = front
    ? {
        open: parseNum(front.Open),
        high: parseNum(front.High),
        low: parseNum(front.Low),
        last: dayLast,
        volume: parseNum(front.Volume),
        settle: parseNum(front.SettlementPrice),
        change: dayChange != null ? round2(dayChange) : null,
        changePct:
          dayChange != null && dayBase != null && dayBase > 0
            ? round2((dayChange / dayBase) * 100)
            : null,
      }
    : null;
  if (contract === "TX") {
    const resolved = resolveTxNight(
      reportNight,
      liveResult.session,
      liveResult.failures,
    );
    // 昨收交叉校驗： live night base vs the official day-session
    // settlement of its start date (this report's front-month
    // day row when the report date is that date).
    const night = resolved
      ? crossCheckTxNightBase(resolved, {
          date: reportDate ?? "",
          settle: day?.settle ?? null,
          month,
        })
      : null;
    return finalizeFuturesLeg({
      contract,
      month,
      reportDate,
      day,
      night,
      nightSettled: reportNight,
      nightUsable: false,
      nightNote:
        night == null
          ? liveResult.failures.length > 0
            ? `即時夜盤未取得（${liveResult.failures.join("；")}）${rows ? "" : "；期交所 DailyMarketReportFut 亦未回應"}`
            : "夜盤來源未回傳盤後交易時段資料"
          : null,
      reportError,
    });
  }
  // CDF （台積電期貨） has no verified live-quote mapping; the night
  // leg is the report 盤後 row, judged by the same stale rule.
  return finalizeFuturesLeg({
    contract,
    month,
    reportDate,
    day,
    night: reportNight,
    nightSettled: reportNight,
    nightUsable: false,
    nightNote:
      reportNight == null
        ? rows
          ? "期交所每日行情無台積電期貨盤後列"
          : "期交所每日行情未取得，台積電期貨夜盤未取得"
        : null,
    reportError,
  });
}

function sharedMarketFingerprint(
  s: Omit<SharedMarketSnapshot, "fingerprint" | "snapshotAt">,
): string {
  const lastIndex = s.indexHistory[s.indexHistory.length - 1];
  const nightKey = (leg: SharedFuturesLeg) =>
    leg.night
      ? `${leg.night.startDate}:${leg.night.last}:${leg.night.quoteTime ?? ""}:${leg.night.stale ? "stale" : "fresh"}`
      : "none";
  const intlKey = s.intl
    .map((d) => {
      const day = d.days[d.days.length - 1];
      return `${d.def.key}@${day?.date ?? ""}:${day?.close ?? ""}`;
    })
    .join(",");
  return [
    `idx:${lastIndex?.date ?? ""}:${lastIndex?.close ?? ""}`,
    `tx:${s.tx.reportDate ?? ""}:${s.tx.day?.settle ?? ""}:${nightKey(s.tx)}`,
    `cdf:${s.tsmc.reportDate ?? ""}:${nightKey(s.tsmc)}`,
    `chips:${s.chips.date ?? ""}:${s.chips.foreignTrustYi ?? ""}:${s.chips.marginDeltaLots ?? ""}:${s.chips.putCallOiRatio ?? ""}`,
    `intl:${intlKey}`,
    `fx:${s.usdTwd?.date ?? ""}:${s.usdTwd?.value ?? ""}`,
  ].join("|");
}

/** Re-judge night stale/ongoing against the current Taipei clock
 *  when a stored snapshot is served (a session boundary can pass
 *  inside the 60 s window) and recompute the fingerprint. */
function refreshSnapshotJudgement(
  s: SharedMarketSnapshot,
): SharedMarketSnapshot {
  const refreshLeg = (leg: SharedFuturesLeg): SharedFuturesLeg => {
    const rebuild = (n: TxNightSession | null) =>
      n
        ? makeTxNightSession({
            startDate: n.startDate,
            month: n.month,
            open: n.open,
            high: n.high,
            low: n.low,
            last: n.last,
            volume: n.volume,
            base: n.base,
            baseSource: n.baseSource ?? null,
            baseCheckNote: n.baseCheckNote ?? null,
            change: n.change,
            changePct: n.changePct,
            source: n.source,
            quoteTime: n.quoteTime,
            fallbackNote: n.fallbackNote,
          })
        : null;
    return finalizeFuturesLeg({
      ...leg,
      night: rebuild(leg.night),
      nightSettled: rebuild(leg.nightSettled),
    });
  };
  const refreshed = { ...s, tx: refreshLeg(s.tx), tsmc: refreshLeg(s.tsmc) };
  return { ...refreshed, fingerprint: sharedMarketFingerprint(refreshed) };
}

async function buildSharedMarketSnapshot(
  force: boolean,
): Promise<SharedMarketSnapshot> {
  const errors: string[] = [];
  const [
    indexHistory,
    intl,
    taifex,
    liveResult,
    bfi,
    marginRows,
    putCall,
    usdTwd,
  ] = await Promise.all([
    fetchIndexHistory().catch((err: unknown) => {
      errors.push(
        `加權指數歷史未取得（${err instanceof Error ? err.message : String(err)}）`,
      );
      return [] as IndexDay[];
    }),
    fetchIntlIndices(force).catch(() => [] as IntlIndexData[]),
    loadTaifexReportRows()
      .then((rows) => ({ rows, error: null as string | null }))
      .catch((err: unknown) => ({
        rows: null as TaifexReportRow[] | null,
        error: err instanceof Error ? err.message : String(err),
      })),
    fetchTxNightLiveDetailed(force).catch((err: unknown) => ({
      session: null,
      failures: [
        `即時夜盤抓取失敗（${err instanceof Error ? err.message : String(err)}）`,
      ],
    })),
    loadBfi82u().catch(() => null),
    loadMiMargnLatest().catch(() => null),
    loadPutCallRatio(),
    fetchUsdTwd(),
  ]);
  if (taifex.error) {
    errors.push(`期交所每日行情未取得（${taifex.error}）`);
  }
  if (intl.length === 0) errors.push("國際指數未取得");
  const inst = parseInstitutionalSplit(bfi);
  const base: Omit<SharedMarketSnapshot, "fingerprint"> = {
    snapshotAt: new Date().toISOString(),
    indexHistory,
    indexAsOf: indexHistory[indexHistory.length - 1]?.date ?? null,
    intl,
    tx: buildFuturesLeg("TX", taifex.rows, taifex.error, liveResult),
    tsmc: buildFuturesLeg("CDF", taifex.rows, taifex.error, liveResult),
    chips: {
      ...inst,
      marginDeltaLots: parseMarginDelta(marginRows),
      putCallOiRatio: putCall?.oiRatio ?? null,
      putCallDate: putCall?.date ?? null,
    },
    usdTwd,
    errors,
  };
  return { ...base, fingerprint: sharedMarketFingerprint(base) };
}

function mergeSnapshot(old: SharedMarketSnapshot, fresh: SharedMarketSnapshot) {
  const legs = (a:SharedFuturesLeg,b:SharedFuturesLeg) => {
    const day = newer(a.day ? a : null,b.day ? b : null,x=>x.reportDate) ?? b;
    return {...b, reportDate:day.reportDate, day:day.day, month:day.month,
      night:newer(a.night,b.night,n=>n.startDate),
      nightSettled:newer(a.nightSettled,b.nightSettled,n=>n.startDate)};
  };
  const index = fresh.indexHistory.length && (fresh.indexAsOf ?? "") >= (old.indexAsOf ?? "") ? fresh : old;
  const chips = newer(old.chips,fresh.chips,c=>c.date) ?? fresh.chips;
  const pc = newer(old.chips,fresh.chips.putCallOiRatio == null ? null : fresh.chips,c=>c.putCallDate) ?? fresh.chips;
  const merged = {...chips,putCallDate:pc.putCallDate,putCallOiRatio:pc.putCallOiRatio};
  if (fresh.chips.date && fresh.chips.date === old.chips.date) {
    for (const k of ["foreignYi","trustYi","dealerYi","foreignTrustYi","marginDeltaLots"] as const)
      merged[k] ??= old.chips[k];
  }
  return refreshSnapshotJudgement({...fresh,indexHistory:index.indexHistory,indexAsOf:index.indexAsOf,
    intl:mergeSeries(old.intl,fresh.intl),tx:legs(old.tx,fresh.tx),tsmc:legs(old.tsmc,fresh.tsmc),
    chips:merged,usdTwd:newer(old.usdTwd,fresh.usdTwd,r=>r.date)});
}

let sharedMarketCache: { at: number; ttl: number; value: SharedMarketSnapshot } | null =
  null;

let sharedMarketInFlight: Promise<SharedMarketSnapshot> | null = null;

/** The one current-market snapshot every module reads. Served
 *  from memory, else the shared DB row, else rebuilt once
 *  (in-flight deduped) from the shared download layer and stored
 *  back for other processes. force （更新預估/預熱） rebuilds and
 *  forces the intl tail + live night legs. */
export async function loadSharedMarketSnapshot(
  opts: { force?: boolean } = {},
): Promise<SharedMarketSnapshot> {
  const force = opts.force ?? false;
  if (
    !force &&
    sharedMarketCache &&
    Date.now() - sharedMarketCache.at < sharedMarketCache.ttl
  ) {
    return refreshSnapshotJudgement(sharedMarketCache.value);
  }
  const row = await dlGet("shared-market:latest");
  const stored = dlParse<SharedMarketSnapshot>(row);
  if (!force) {
    if (dlIsFresh(row)) {
      if (
        stored &&
        typeof stored.snapshotAt === "string" &&
        Array.isArray(stored.indexHistory) &&
        Array.isArray(stored.intl) &&
        stored.tx && stored.tsmc &&
        stored.chips
      ) {
        sharedMarketCache = {
          at: row?.fetchedAt.getTime() ?? Date.now(),
          ttl: row?.expiresAt ? row.expiresAt.getTime() - row.fetchedAt.getTime() : SHARED_MARKET_TTL_MS,
          value: stored,
        };
        return refreshSnapshotJudgement(stored);
      }
    }
  }
  if (sharedMarketInFlight) return sharedMarketInFlight;
  const previous = sharedMarketCache?.value ?? (stored?.tx && stored.tsmc && stored.chips && Array.isArray(stored.intl) && Array.isArray(stored.indexHistory) ? stored : null);
  sharedMarketInFlight = buildSharedMarketSnapshot(force)
    .then(async (fresh) => {
      const degraded = !fresh.indexHistory.length || !fresh.intl.length || fresh.errors.length > 0;
      const ttl = cacheLifetime(degraded);
      if (previous && !fresh.indexHistory.length && !fresh.intl.length && !fresh.tx.night && !fresh.tx.day && !fresh.tsmc.night && !fresh.tsmc.day && !fresh.usdTwd && !fresh.chips.date) {
        sharedMarketCache = {at:Date.now(), ttl, value:previous};
        return refreshSnapshotJudgement(previous);
      }
      const snapshot = previous ? mergeSnapshot(previous,fresh) : fresh;
      sharedMarketCache = { at: Date.now(), ttl, value: snapshot };
      await dlPut(
        "shared-market:latest",
        "shared_market",
        snapshot,
        "共用市場快照（證交所／期交所／Yahoo）",
        snapshot.indexAsOf,
        ttl,
      );
      return snapshot;
    }).catch(error => {
      if (!previous) throw error;
      sharedMarketCache = {at:Date.now(), ttl:cacheLifetime(true), value:previous};
      return refreshSnapshotJudgement(previous);
    })
    .finally(() => {
      sharedMarketInFlight = null;
    });
  return sharedMarketInFlight;
}

/** Market-state identity for heavy result caches （方法試算/AI/
 *  作戰室）: session/stale/intl/index/chips-date changes invalidate,
 *  a ticking night price inside the same session does not force a
 *  full recompute on every open (their TTL still bounds age). */
export function sharedMarketStateKey(s: SharedMarketSnapshot): string {
  const intlKey = s.intl
    .map((d) => `${d.def.key}@${d.days[d.days.length - 1]?.date ?? ""}`)
    .join(",");
  return [
    `idx:${s.indexAsOf ?? ""}`,
    `tx:${s.tx.night?.startDate ?? ""}:${s.tx.night?.stale ? "stale" : "fresh"}`,
    `chips:${s.chips.date ?? ""}`,
    `intl:${intlKey}`,
  ].join("|");
}

/** Chips view of one shared snapshot instance (方法1/LSTM). */
export function chipsSnapshotOf(market: SharedMarketSnapshot): ChipsSnapshot {
  const night = market.tx.night;
  const usable = market.tx.nightUsable && night != null;
  return {
    foreignTrustYi: market.chips.foreignTrustYi,
    marginDeltaLots: market.chips.marginDeltaLots,
    nightPct: usable ? night.changePct : null,
    nightMonth: usable ? night.month : null,
    nightLast: usable ? night.last : null,
    nightDate: usable ? night.label : null,
    nightSource: usable ? night.source : null,
    nightQuoteTime: usable ? night.quoteTime : null,
    nightNote: market.tx.nightNote,
  };
}
