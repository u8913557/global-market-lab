import {
  TAIFEX_MIS_QUOTE_URL,
  YAHOO_WTX_URL,
  dlGet,
  dlIsFresh,
  dlParse,
  fetchJson,
  mdLabel,
  parseNum,
  storeTxNightSnapshot,
  taipeiNowParts,
  txNightLiveCache,
  txNightLiveInFlight,
  type TxNightLiveResult,
  type TxNightSession,
} from "./shared-market-runtime";
import { isoAddDays, prevWeekdayIso } from "./shared-etf-history";
import { crossCheckBasePrice } from "./engine";

function txNightLabel(startDate: string): string {
  return `${mdLabel(startDate)} 15:00–${mdLabel(isoAddDays(startDate, 1))} 05:00 夜盤`;
}

// Start date of the latest night session that has begun by now
// (Taipei clock, weekday calendar; exchange holidays are not in
// this calendar, so on a holiday the freshness note names the
// expected session explicitly and a live quote still wins).
// Sessions open Mon–Fri 15:00 and close the next day 05:00.
function expectedLatestTxNightStart(): string {
  const now = taipeiNowParts();
  if (now.minutes >= 15 * 60 && now.dow >= 1 && now.dow <= 5) {
    return now.today;
  }
  return prevWeekdayIso(now.today);
}

export function makeTxNightSession(fields: {
  startDate: string;
  month: string;
  open: number | null;
  high: number | null;
  low: number | null;
  last: number;
  volume: number | null;
  base: number | null;
  baseSource?: string | null;
  baseCheckNote?: string | null;
  change: number | null;
  changePct: number | null;
  source: string;
  quoteTime?: string | null;
  fallbackNote?: string | null;
}): TxNightSession {
  const now = taipeiNowParts();
  const endDate = isoAddDays(fields.startDate, 1);
  const label = txNightLabel(fields.startDate);
  const expected = expectedLatestTxNightStart();
  const stale = fields.startDate < expected;
  const ongoing =
    (fields.startDate === now.today && now.minutes >= 15 * 60) ||
    (endDate === now.today && now.minutes < 5 * 60);
  const quoteSuffix = fields.quoteTime
    ? `，報價時間 ${fields.quoteTime}（台北）`
    : "";
  const freshnessNote = stale
    ? `過期／尚未更新：最新一節夜盤（${txNightLabel(expected)}）尚未取得，顯示的是上一節（${label}），不以舊值代替最新夜盤${quoteSuffix}`
    : ongoing
      ? `夜盤進行中（${label}），為盤後即時行情${quoteSuffix}`
      : `最新完成夜盤（${label}）${quoteSuffix}`;
  return {
    ...fields,
    baseSource: fields.baseSource ?? null,
    baseCheckNote: fields.baseCheckNote ?? null,
    quoteTime: fields.quoteTime ?? null,
    fallbackNote: fields.fallbackNote ?? null,
    endDate,
    label,
    stale,
    ongoing,
    freshnessNote,
  };
}

// The 盤後 row of a DailyMarketReportFut report dated reportDate:
// the session that started the previous weekday 15:00 and ended
// reportDate 05:00. Change / % are the row's own fields (already
// paired vs the previous trading day's settlement); the base is
// recovered as last - change for display.
export function txNightFromReportRow(
  row: Record<string, string> | undefined,
  month: string,
  reportDate: string,
): TxNightSession | null {
  const last = parseNum(row?.Last);
  if (!row || last == null || last <= 0 || !reportDate) return null;
  const change = parseNum(row.Change);
  const pctField = parseNum(row["%"]);
  const base = change != null ? last - change : null;
  const changePct =
    change != null && base != null && base > 0
      ? (change / base) * 100
      : pctField;
  return makeTxNightSession({
    startDate: prevWeekdayIso(reportDate),
    month,
    open: parseNum(row.Open),
    high: parseNum(row.High),
    low: parseNum(row.Low),
    last,
    volume: parseNum(row.Volume),
    base,
    baseSource: "期交所 DailyMarketReportFut 盤後列（官方結算配對）",
    change,
    changePct,
    source: "期交所 DailyMarketReportFut 盤後列",
  });
}

/** 昨收基準交叉校驗 (P1, 比照 ^TWII previousClose 校驗：官方
 *  優先、與前一交易日收盤交叉、不符明示缺因不判讀）. The live
 *  night base (Yahoo previousClose / MIS CRefPrice) is checked
 *  against the official TAIFEX day-session settlement of the
 *  session's start date when the daily report for that date is
 *  published and the contract month matches (Yahoo 近一 carries
 *  no month and is taken as the front month). On mismatch the
 *  official settlement becomes the displayed base, change /
 *  changePct are nulled (scoring gate nightUsable then fails —
 *  不判讀）, and the note states both values. When the official
 *  settlement is not yet published the candidate stands with an
 *  un-cross-checked disclosure. Report-row sessions are official
 *  already and pass through. Pure. */
export function crossCheckTxNightBase(
  session: TxNightSession,
  official: { date: string; settle: number | null; month: string } | null,
): TxNightSession {
  if (session.source.includes("DailyMarketReportFut")) return session;
  // Idempotent: a session already nulled for a base mismatch
  // (stored snapshot served again) keeps its verdict.
  if (session.baseCheckNote?.includes("不符")) return session;
  const monthOk =
    !session.month || !official?.month || session.month === official.month;
  const officialSettle =
    official && official.date === session.startDate && monthOk
      ? official.settle
      : null;
  const check = crossCheckBasePrice(session.base, officialSettle);
  if (check.status === "match") {
    return {
      ...session,
      baseSource: `${session.baseSource ?? "夜盤昨收基準"}，已與期交所 ${session.startDate} 日盤結算 ${officialSettle?.toLocaleString("zh-TW")} 交叉校驗一致`,
      baseCheckNote: null,
    };
  }
  if (check.status === "mismatch") {
    const note = `夜盤昨收基準不符：${session.baseSource ?? "來源基準"} ${session.base?.toLocaleString("zh-TW")} 與期交所 ${session.startDate} 日盤結算 ${officialSettle?.toLocaleString("zh-TW")} 不一致，漲跌留空不判讀（顯示基準改用期交所結算）`;
    return {
      ...session,
      base: officialSettle,
      baseSource: `期交所 ${session.startDate} 日盤結算（官方優先）`,
      baseCheckNote: note,
      change: null,
      changePct: null,
      fallbackNote: session.fallbackNote
        ? `${session.fallbackNote}；${note}`
        : note,
    };
  }
  if (check.status === "unavailable") {
    const note = `期交所 ${session.startDate} 日盤結算尚未發布或月份不符，夜盤昨收基準（${session.baseSource ?? "來源基準"}）未交叉校驗`;
    return {
      ...session,
      baseCheckNote: note,
      fallbackNote: session.fallbackNote
        ? `${session.fallbackNote}；${note}`
        : note,
    };
  }
  return session;
}

export async function fetchTxNightLiveDetailed(
  force = false,
): Promise<TxNightLiveResult> {
  const ttl = txNightLiveCache.current?.value.session ? 30 * 1000 : 10 * 1000;
  if (
    !force &&
    txNightLiveCache.current &&
    Date.now() - txNightLiveCache.current.at < ttl
  ) {
    return txNightLiveCache.current.value;
  }
  // Stored latest night quote inside its 30 s window serves from
  // the DB (survives process restarts; stale/freshness re-judged).
  const storedNightRow = await dlGet("tx-night:latest");
  const storedNight = dlParse<TxNightSession>(storedNightRow);
  const rebuildStored = (
    fallbackNote: string | null,
  ): TxNightSession | null =>
    storedNight
      ? makeTxNightSession({
          startDate: storedNight.startDate,
          month: storedNight.month,
          open: storedNight.open,
          high: storedNight.high,
          low: storedNight.low,
          last: storedNight.last,
          volume: storedNight.volume,
          base: storedNight.base,
          baseSource: storedNight.baseSource ?? null,
          baseCheckNote: storedNight.baseCheckNote ?? null,
          change: storedNight.change,
          changePct: storedNight.changePct,
          source: storedNight.source,
          quoteTime: storedNight.quoteTime,
          fallbackNote,
        })
      : null;
  if (
    !force &&
    dlIsFresh(storedNightRow) &&
    storedNight &&
    storedNight.startDate === expectedLatestTxNightStart()
  ) {
    const session = rebuildStored(storedNight.fallbackNote);
    if (session) {
      const value: TxNightLiveResult = { session, failures: [] };
      txNightLiveCache.current = { at: Date.now(), value };
      return value;
    }
  }
  if (txNightLiveInFlight.current) return txNightLiveInFlight.current;
  txNightLiveInFlight.current = fetchTxNightLiveUncached()
    .then(async (fetched) => {
      let value = fetched;
      // Never let an older live session overwrite the stored
      // latest night quote.
      if (
        value.session &&
        (!storedNight || value.session.startDate >= storedNight.startDate)
      ) {
        await storeTxNightSnapshot(value.session);
      }
      // Stored completed-night fallback: once the day session
      // opens, Yahoo WTX& becomes a day quote (rejected above),
      // TAIFEX MIS answers 429 to cloud IPs, and the daily
      // report still carries the night before last — so without
      // this leg the panel fell back to a two-sessions-old night
      // flagged stale all day, even though the completed night
      // quote was already stored that morning. Serve that stored
      // quote (real, quote-time labelled, never presented as the
      // settled report row) when that session has completed and
      // no newer live session was fetched. This also covers the
      // first hours of a new night session whose live legs fail:
      // the stored previous completed session (2026-12-24
      // 15:26: the 12/23–12/24 session, close 38,162) is shown
      // flagged stale with the reason, instead of silently
      // dropping to the report's two-sessions-old settled row
      // (12/22–12/23) as 方法1/作戰室 did that afternoon. Signal
      // consumers still gate on the stale flag and do not score
      // it; an ongoing session's own stored quote is NOT served
      // as live (completed check), and a stored session older
      // than the long-holiday bound is not served at all.
      const expected = expectedLatestTxNightStart();
      if (
        storedNight &&
        storedNight.startDate <= expected &&
        storedNight.startDate >= isoAddDays(expected, -14) &&
        (!value.session || value.session.startDate < storedNight.startDate)
      ) {
        const now = taipeiNowParts();
        const endDate = isoAddDays(storedNight.startDate, 1);
        const completed =
          now.today > endDate ||
          (now.today === endDate && now.minutes >= 5 * 60);
        if (completed) {
          const reason =
            value.failures.length > 0
              ? value.failures.join("；")
              : "即時來源只回傳上一節夜盤";
          const session = rebuildStored(
            storedNight.startDate === expected
              ? `即時夜盤來源未取得（${reason}），顯示入庫的該節夜盤最後報價（報價時間 ${storedNight.quoteTime ?? "未標示"}），非期交所結算列`
              : `最新一節夜盤（${txNightLabel(expected)}）即時來源未取得（${reason}），顯示入庫的上一完成節夜盤最後報價（報價時間 ${storedNight.quoteTime ?? "未標示"}），非期交所結算列`,
          );
          if (session) value = { session, failures: value.failures };
        }
      }
      txNightLiveCache.current = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      txNightLiveInFlight.current = null;
    });
  return txNightLiveInFlight.current;
}

async function fetchTxNightLiveUncached(): Promise<TxNightLiveResult> {
  const yahoo = await fetchTxNightYahoo();
  if (yahoo.session) return { session: yahoo.session, failures: [] };
  const mis = await fetchTxNightMis();
  const failures = [yahoo.failure, mis.failure].filter(
    (f): f is string => f != null,
  );
  if (mis.session) {
    return {
      session: {
        ...mis.session,
        fallbackNote: `Yahoo 台灣站夜盤未採用：${yahoo.failure ?? "未取得"}；改用期交所 MIS 盤後行情`,
      },
      failures,
    };
  }
  return { session: null, failures };
}

async function fetchTxNightYahoo(): Promise<{
  session: TxNightSession | null;
  failure: string | null;
}> {
  const fail = (failure: string) => ({ session: null, failure });
  try {
    const payload = (await fetchJson(YAHOO_WTX_URL, 10000, {
      Referer: "https://tw.stock.yahoo.com/quote/WTX%26",
      Accept: "application/json",
    })) as Array<{
      chart?: {
        meta?: {
          symbol?: string;
          regularMarketPrice?: number;
          regularMarketTime?: number;
          chartPreviousClose?: number;
          previousClose?: number;
        };
        timestamp?: Array<number | null>;
        indicators?: {
          quote?: Array<{
            open?: Array<number | null>;
            high?: Array<number | null>;
            low?: Array<number | null>;
            close?: Array<number | null>;
            volume?: Array<number | null>;
          }>;
        };
        quote?: {
          openPrice?: string;
          dayHighPrice?: string;
          dayLowPrice?: string;
          volume?: string;
          previousClose?: string;
          // True UTC instant of Yahoo's last quote refresh; the
          // corroborating clock for the whole-day timestamp shift
          // normalization below.
          refreshedTs?: string;
        };
      };
    }>;
    const chart = Array.isArray(payload) ? payload[0]?.chart : undefined;
    const meta = chart?.meta;
    const rawQuoteTimeSec = meta?.regularMarketTime;
    if (!chart || !meta || rawQuoteTimeSec == null || !(rawQuoteTimeSec > 0)) {
      return fail("Yahoo 台灣站未回傳台指期近一（WTX&）報價");
    }
    // Whole-day timestamp shift over a holiday stretch (verified
    // 2026-12-24 15:30 Taipei, the night session before the
    // 12/25 行憲紀念日 closure + weekend): the session trades
    // live — bid/ask and volume move, quote.refreshedTs is the
    // true current instant — but regularMarketTime and every
    // 1-minute bar are stamped exactly +3 calendar days
    // (12/27 15:30), because Yahoo attributes the session to the
    // next trading day (12/28) and dates its tick window from
    // the evening before that day. Rejecting the quote as
    // "from the future" threw away the only live night source
    // (TAIFEX MIS answers 429 to cloud IPs), so the report tile
    // froze null, the war-room panel fell back to the
    // two-sessions-old settled row, and 方法1 scored the night
    // leg 資料不足 (user reports 2026-12-24 15:30). Normalize
    // only a whole-day shift (Taipei wall clock preserved) and
    // only when refreshedTs corroborates it: the adjusted quote
    // must land in the recent past and refreshedTs must sit
    // between just before it and now. Anything else future-
    // stamped stays rejected with the reason stated.
    let quoteTimeSec = rawQuoteTimeSec;
    let shiftDays = 0;
    const nowSec = Date.now() / 1000;
    if (quoteTimeSec > nowSec + 5 * 60) {
      const days = Math.round((quoteTimeSec - nowSec) / 86400);
      const adjusted = quoteTimeSec - days * 86400;
      const refreshedSec =
        Date.parse(chart.quote?.refreshedTs ?? "") / 1000;
      const corroborated =
        days >= 1 &&
        days <= 7 &&
        adjusted <= nowSec + 5 * 60 &&
        adjusted >= nowSec - 4 * 86400 &&
        Number.isFinite(refreshedSec) &&
        refreshedSec <= nowSec + 5 * 60 &&
        refreshedSec >= adjusted - 6 * 3600;
      if (!corroborated) {
        return fail("Yahoo 台灣站報價時間異常（在未來），未採用");
      }
      shiftDays = days;
      quoteTimeSec = adjusted;
    }
    // Taipei wall-clock parts of the quote timestamp.
    const tp = new Date(quoteTimeSec * 1000 + 8 * 60 * 60 * 1000);
    const quoteDate = `${tp.getUTCFullYear()}-${String(tp.getUTCMonth() + 1).padStart(2, "0")}-${String(tp.getUTCDate()).padStart(2, "0")}`;
    const quoteMinutes = tp.getUTCHours() * 60 + tp.getUTCMinutes();
    const quoteTime = `${mdLabel(quoteDate)} ${String(tp.getUTCHours()).padStart(2, "0")}:${String(tp.getUTCMinutes()).padStart(2, "0")}:${String(tp.getUTCSeconds()).padStart(2, "0")}`;
    // Night window: 15:00–05:00, closing tick inclusive. Yahoo
    // stamps the completed night session's frozen quote exactly
    // 05:00:00 (verified 2026-12-24 08:17 Taipei:
    // regularMarketTime 12/24 05:00:00, last 38,162 vs
    // previousClose 37,364, last 1-minute bar 05:00) — rejecting
    // 05:00 as a day quote threw away every completed night
    // session each morning, and with TAIFEX MIS answering 429 to
    // cloud IPs and the daily report one session behind, the
    // panel showed the previous night as stale （使用者 2026-12-24
    // 08:16 回報「台指夜盤資料更新不到」). A quote stamped after
    // 05:00 and before 15:00 is the day session (or its frozen
    // close) — not a night quote.
    if (quoteMinutes > 5 * 60 && quoteMinutes < 15 * 60) {
      return fail(
        `Yahoo 台灣站目前為日盤報價（${quoteTime}），非夜盤`,
      );
    }
    const startDate =
      quoteMinutes >= 15 * 60 ? quoteDate : isoAddDays(quoteDate, -1);
    // During the ongoing night session a quote older than 20
    // minutes is a stalled feed, not a live price; after the
    // 05:00 close the frozen quote stays valid until the day
    // session replaces it (handled by the window check above).
    const now = taipeiNowParts();
    const ongoingNow =
      (startDate === now.today && now.minutes >= 15 * 60) ||
      (isoAddDays(startDate, 1) === now.today && now.minutes < 5 * 60);
    if (ongoingNow && Date.now() - quoteTimeSec * 1000 > 20 * 60 * 1000) {
      return fail(
        `Yahoo 台灣站夜盤報價停在 ${quoteTime}（超過 20 分鐘未更新），未採用`,
      );
    }
    // Bars inside this night session only, up to the quote time;
    // the series also carries the next day session and future
    // null minutes, which must never enter the night OHLC.
    const sessionStartSec =
      Date.parse(`${startDate}T15:00:00+08:00`) / 1000;
    const sessionEndSec = sessionStartSec + 14 * 60 * 60;
    const bars = chart.indicators?.quote?.[0];
    const stamps = chart.timestamp ?? [];
    let open: number | null = null;
    let high: number | null = null;
    let low: number | null = null;
    let lastClose: number | null = null;
    let barVolume = 0;
    let sawBar = false;
    for (let i = 0; i < stamps.length; i++) {
      const rawT = stamps[i];
      // Bars carry the same whole-day shift as the quote stamp.
      const t = rawT == null ? null : rawT - shiftDays * 86400;
      if (t == null || t < sessionStartSec || t > sessionEndSec) continue;
      if (t > quoteTimeSec + 60) continue;
      const close = bars?.close?.[i];
      if (close == null || !(close > 0)) continue;
      sawBar = true;
      lastClose = close;
      const o = bars?.open?.[i];
      if (open == null && o != null && o > 0) open = o;
      const h = bars?.high?.[i];
      if (h != null && h > 0) high = high == null ? h : Math.max(high, h);
      const l = bars?.low?.[i];
      if (l != null && l > 0) low = low == null ? l : Math.min(low, l);
      const v = bars?.volume?.[i];
      if (v != null && v > 0) barVolume += v;
    }
    const last =
      lastClose ??
      (meta.regularMarketPrice != null && meta.regularMarketPrice > 0
        ? meta.regularMarketPrice
        : null);
    if (last == null) {
      return fail("Yahoo 台灣站未回傳台指期近一夜盤成交價");
    }
    const base =
      meta.chartPreviousClose != null && meta.chartPreviousClose > 0
        ? meta.chartPreviousClose
        : meta.previousClose != null && meta.previousClose > 0
          ? meta.previousClose
          : parseNum(chart.quote?.previousClose);
    const change = base != null && base > 0 ? last - base : null;
    const changePct =
      change != null && base != null && base > 0
        ? (change / base) * 100
        : null;
    const positive = (v: number | null) => (v != null && v > 0 ? v : null);
    return {
      session: makeTxNightSession({
        startDate,
        month: "",
        open: open ?? positive(parseNum(chart.quote?.openPrice)),
        high: high ?? positive(parseNum(chart.quote?.dayHighPrice)),
        low: low ?? positive(parseNum(chart.quote?.dayLowPrice)),
        last,
        volume:
          positive(parseNum(chart.quote?.volume)) ??
          (sawBar && barVolume > 0 ? barVolume : null),
        base: positive(base),
        baseSource: "Yahoo 台灣站 previousClose",
        change,
        changePct,
        source: "Yahoo 台灣站台指期近一（WTX&）即時行情",
        quoteTime,
        fallbackNote:
          shiftDays > 0
            ? `Yahoo 台灣站報價時間戳超前 ${shiftDays} 天（連假期間歸屬次一交易日），已依台北牆鐘時間與 refreshedTs 校正為 ${quoteTime}（台北）`
            : null,
      }),
      failure: null,
    };
  } catch (err) {
    return fail(
      `Yahoo 台灣站夜盤抓取失敗（${err instanceof Error ? err.message : String(err)}）`,
    );
  }
}

// Backup live 盤後 quote from the TAIFEX MIS quote list
// (MarketType "1" = 盤後）. Front month = highest night-session
// volume among the TXF *-M rows with a real last price. CDate is
// the session start date; CRefPrice is the previous day
// settlement the change pairs against; CTime is the quote time.
async function fetchTxNightMis(): Promise<{
  session: TxNightSession | null;
  failure: string | null;
}> {
  const fail = (failure: string) => ({ session: null, failure });
  try {
    // One retry: the MIS host sits behind Cloudflare and answers
    // intermittent 520s (observed 2026-12-16 morning); a second
    // attempt a moment later usually lands. Cloud IPs also draw
    // 429s (2026-12-22), which is why Yahoo is primary now.
    type TxMisPayload = {
      RtData?: { QuoteList?: Array<Record<string, string>> };
    };
    let payload: TxMisPayload | null = null;
    let lastStatus: string | null = null;
    for (let attempt = 0; attempt < 2 && !payload; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 800));
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(TAIFEX_MIS_QUOTE_URL, {
          method: "POST",
          headers: {
            "User-Agent": "Mozilla/5.0",
            "Content-Type": "application/json",
            Referer: "https://mis.taifex.com.tw/futures/",
          },
          body: JSON.stringify({
            MarketType: "1",
            SymbolType: "F",
            KindID: "1",
            CID: "TXF",
            ExpireMonth: "",
            RowSize: "全部",
            PageNo: "",
            SortColumn: "",
            AscDesc: "A",
          }),
          signal: ctrl.signal,
        });
        if (res.ok) payload = (await res.json()) as TxMisPayload;
        else lastStatus = `HTTP ${res.status}`;
      } catch (err) {
        lastStatus = err instanceof Error ? err.message : String(err);
      } finally {
        clearTimeout(timer);
      }
    }
    if (!payload) {
      return fail(
        `期交所 MIS 盤後行情未回應${lastStatus ? `（${lastStatus}）` : ""}`,
      );
    }
    const rows = (payload.RtData?.QuoteList ?? []).filter((r) =>
      String(r.SymbolID ?? "").endsWith("-M"),
    );
    let best: Record<string, string> | undefined;
    let bestVol = -1;
    for (const r of rows) {
      const last = parseNum(r.CLastPrice);
      const vol = parseNum(r.CTotalVolume) ?? 0;
      if (last == null || last <= 0 || vol <= 0) continue;
      if (vol > bestVol) {
        bestVol = vol;
        best = r;
      }
    }
    if (!best) return fail("期交所 MIS 未回傳 TX 盤後成交列");
    const last = parseNum(best.CLastPrice);
    const rawDate = String(best.CDate ?? "");
    if (last == null || last <= 0 || !/^\d{8}$/.test(rawDate)) {
      return fail("期交所 MIS 盤後列缺成交價或日期");
    }
    const startDate = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
    // SymbolID TXF<month code A–L><year digit>-M, e.g. TXFL6-M =
    // 202612. The year digit resolves against the Taipei year.
    let month = "";
    const m = /^TXF([A-L])(\d)-M$/.exec(String(best.SymbolID ?? ""));
    if (m) {
      const mm = String((m[1] ?? "A").charCodeAt(0) - 64).padStart(2, "0");
      const digit = Number(m[2]);
      const thisYear = Number(taipeiNowParts().today.slice(0, 4));
      let year = thisYear;
      for (let y = thisYear - 1; y <= thisYear + 2; y++) {
        if (y % 10 === digit) year = y;
      }
      month = `${year}${mm}`;
    }
    const base = parseNum(best.CRefPrice);
    const change =
      base != null && base > 0 ? last - base : parseNum(best.CDiff);
    const changePct =
      change != null && base != null && base > 0
        ? (change / base) * 100
        : parseNum(best.CDiffRate);
    const positive = (v: number | null) => (v != null && v > 0 ? v : null);
    const rawTime = String(best.CTime ?? "").trim();
    // CTime after midnight belongs to the session's end date.
    const quoteTime = /^\d{6}$/.test(rawTime)
      ? `${mdLabel(Number(rawTime.slice(0, 2)) < 12 ? isoAddDays(startDate, 1) : startDate)} ${rawTime.slice(0, 2)}:${rawTime.slice(2, 4)}:${rawTime.slice(4, 6)}`
      : null;
    return {
      session: makeTxNightSession({
        startDate,
        month,
        open: positive(parseNum(best.COpenPrice)),
        high: positive(parseNum(best.CHighPrice)),
        low: positive(parseNum(best.CLowPrice)),
        last,
        volume: parseNum(best.CTotalVolume),
        base: positive(base),
        baseSource: "期交所 MIS CRefPrice（官方參考價）",
        change,
        changePct,
        source: "期交所 MIS 盤後行情（即時）",
        quoteTime,
      }),
      failure: null,
    };
  } catch (err) {
    return fail(
      `期交所 MIS 盤後行情抓取失敗（${err instanceof Error ? err.message : String(err)}）`,
    );
  }
}
