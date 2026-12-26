import {eligibleShares} from "./shared/receipts";
import {sameSession,valuationDay} from "./shared/valuation";
import {
  DIV_ACCOUNTS,
  divAddMonths,
  divAddMonthsToIso,
  divDaysBetween,
  divFetchText,
  divMedian,
  divMonthKey,
  loadEtffortuneDividends,
  loadTwt49uHistory,
  type DivAccountKey,
  type DivAnnouncedRow,
  type DivCashEvent,
  type DivCashflowOut,
  type DivCashflowView,
  type DivHistoryEvent,
} from "./shared-opening-replay";
import { ACCOUNT_1_LABEL, ACCOUNT_2_LABEL } from "./account-labels";
import {
  NAME_BY_SYMBOL,
  OTC_SYMBOLS,
  TPEX_EXRIGHT_URL,
  TWT48U_ALL_URL,
  brokerAccountLabel,
  cachedDownload,
  fetchJson,
  latestQuoteBySymbol,
  parseNum,
  personalAccountBases,
  quoteOut,
  rocToIso,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import { fetchYahooDailySeries } from "./market-yahoo-series";
import { loadMopsAnnouncements } from "./market-announcements";
import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  adjustPosition,
} from "./real-holdings-logic";
import {
  fetchEtfBasics,
} from "./shared-market-boards";
import {
  ensureCorporateActions,
} from "./shared-backtest-model";
import {
  eq,
} from "drizzle-orm";
import {
  mapPool,
} from "./shared-etf-history";
import {
  addDaysIso,
} from "./shared-prediction-engine";
import {
  dividendCadence,
} from "./etf-categories";

/** Parse one MOPS announcement body for dividend schedule fields
 *  （投信收益分配公告 / 公司股利公告）. Returns null when the body
 *  carries no ex-dividend date. */
function parseMopsDividend(body: string): DivAnnouncedRow | null {
  const rocSlash = (raw: string | undefined): string => {
    if (!raw) return "";
    const m = /(\d{3})\/(\d{2})\/(\d{2})/.exec(raw);
    return m ? `${Number(m[1]) + 1911}-${m[2]}-${m[3]}` : "";
  };
  const exDate = rocSlash(
    /除息交易日[:：]?\s*(\d{3}\/\d{2}\/\d{2})/.exec(body)?.[1],
  );
  if (!exDate) return null;
  const payDate = rocSlash(
    /(?:收益分配發放日|現金股利發放日|股利發放日)[:：]?\s*(\d{3}\/\d{2}\/\d{2})/.exec(
      body,
    )?.[1],
  );
  const perUnitRaw =
    /每受益權單位配發金額[:：]?\s*(?:新臺幣|新台幣)?\s*([0-9]+(?:\.[0-9]+)?)\s*元/.exec(
      body,
    )?.[1] ??
    /每股配發(?:現金股利)?[:：]?\s*(?:新臺幣|新台幣)?\s*([0-9]+(?:\.[0-9]+)?)\s*元/.exec(
      body,
    )?.[1];
  const perUnit = perUnitRaw ? Number.parseFloat(perUnitRaw) : null;
  return {
    exDate,
    payDate,
    perUnit: perUnit != null && perUnit > 0 ? perUnit : null,
  };
}

/** MoneyDJ （第三方） ETF Beta from the 報酬分析 page. Failures are
 *  cached as an explicit missing note for 6 hours so a blocked
 *  source is not hammered on every page open. */
async function loadMoneydjBeta(symbol: string): Promise<{
  beta1y: number | null;
  beta3y: number | null;
  note: string;
  fetchedAt: string;
}> {
  try {
    const { value, fetchedAt } = await cachedDownload<{
      beta1y: number | null;
      beta3y: number | null;
      note: string;
    }>(
      `divcash:moneydj-beta:${symbol}`,
      "third_party_moneydj",
      "MoneyDJ 理財網（第三方）",
      6 * 60 * 60 * 1000,
      async () => {
        const { status, text } = await divFetchText(
          `https://www.moneydj.com/etf/x/basic/basic0008.xdjhtm?etfid=${symbol}.tw`,
        );
        if (status !== 200) {
          return { beta1y: null, beta3y: null, note: `抓取失敗（HTTP ${status}）` };
        }
        if (text.includes("查無此ETF")) {
          return { beta1y: null, beta3y: null, note: "MoneyDJ 查無此 ETF" };
        }
        const plain = text
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ");
        const m = /Beta\s+(-?[0-9]+(?:\.[0-9]+)?|N\/A)\s+(-?[0-9]+(?:\.[0-9]+)?|N\/A)/.exec(
          plain,
        );
        if (!m) {
          return { beta1y: null, beta3y: null, note: "頁面解析不到 Beta 欄位" };
        }
        const num = (v: string | undefined): number | null => {
          if (!v || v === "N/A") return null;
          const n = Number.parseFloat(v);
          return Number.isFinite(n) ? n : null;
        };
        const beta1y = num(m[1]);
        const beta3y = num(m[2]);
        return {
          beta1y,
          beta3y,
          note:
            beta1y == null && beta3y == null
              ? "MoneyDJ 顯示 N/A（期間不足）"
              : "",
        };
      },
    );
    return { ...value, fetchedAt: new Date(fetchedAt).toISOString() };
  } catch (err) {
    return {
      beta1y: null,
      beta3y: null,
      note: "抓取失敗（連線中斷或逾時），資料缺漏",
      fetchedAt: "",
    };
  }
}

/** Goodinfo （第三方） 填息 attempt. The site currently answers
 *  with a Cloudflare challenge page to this server; that state is
 *  reported as 缺漏， never filled from another definition. */
async function loadGoodinfoFill(symbol: string): Promise<{
  fillRatePct: number | null;
  fillDays: number | null;
  note: string;
  fetchedAt: string;
}> {
  try {
    const { value, fetchedAt } = await cachedDownload<{
      fillRatePct: number | null;
      fillDays: number | null;
      note: string;
    }>(
      `divcash:goodinfo-fill:v2:${symbol}`,
      "third_party_goodinfo",
      "Goodinfo! 台灣股市資訊網（第三方）",
      24 * 60 * 60 * 1000,
      async () => {
        const { status, text } = await divFetchText(
          `https://goodinfo.tw/tw/StockDividendSchedule.asp?STOCK_ID=${symbol}`,
          20000,
        );
        if (
          text.includes("Just a moment") ||
          text.includes("challenges.cloudflare.com")
        ) {
          return {
            fillRatePct: null,
            fillDays: null,
            note: "Goodinfo 回傳 Cloudflare 驗證頁，抓取被擋",
          };
        }
        if (status !== 200) {
          return {
            fillRatePct: null,
            fillDays: null,
            note: `抓取失敗（HTTP ${status}）`,
          };
        }
        const plain = text
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ");
        const rate = /填息率[^0-9-]{0,12}(-?[0-9]+(?:\.[0-9]+)?)\s*%/.exec(plain);
        const days = /填息天數[^0-9-]{0,12}(-?[0-9]+(?:\.[0-9]+)?)/.exec(plain);
        const fillRatePct = rate?.[1] ? Number.parseFloat(rate[1]) : null;
        const fillDays = days?.[1] ? Number.parseFloat(days[1]) : null;
        return {
          fillRatePct,
          fillDays,
          note:
            fillRatePct == null && fillDays == null
              ? "頁面解析不到填息欄位"
              : "",
        };
      },
    );
    return { ...value, fetchedAt: new Date(fetchedAt).toISOString() };
  } catch (err) {
    return {
      fillRatePct: null,
      fillDays: null,
      note: "抓取失敗（連線中斷或逾時），資料缺漏",
      fetchedAt: "",
    };
  }
}

/** Yahoo Finance dividend events fetched directly from the chart
 *  API (12-hour download cache). The durable yahoo_dividend_events
 *  store can lag behind its bar coverage (observed 2026-12-25:
 *  OTC bond-ETF events stopped at 2025-12 while bars were
 *  current), so the cashflow history reads events directly and
 *  falls back to the stored series only when this fetch fails.
 *  Still a labelled fallback source, never official. */
async function loadYahooDividendEvents(
  ticker: string,
  today: string,
): Promise<DivHistoryEvent[]> {
  const fromYear = Number(today.slice(0, 4)) - 2;
  const from = `${fromYear}-01-01`;
  try {
    const { value } = await cachedDownload<DivHistoryEvent[]>(
      `divcash:yahoo-div:${ticker}`,
      "dividend_history",
      "Yahoo Finance 股利事件（備援）",
      12 * 60 * 60 * 1000,
      async () => {
        const url =
          `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}` +
          "?range=5y&interval=1d&events=div";
        const data = (await fetchJson(url, 30000)) as {
          chart?: {
            result?: Array<{
              events?: {
                dividends?: Record<
                  string,
                  { amount?: number; date?: number }
                >;
              };
            }>;
          };
        };
        const divs = data.chart?.result?.[0]?.events?.dividends ?? {};
        const out: DivHistoryEvent[] = [];
        for (const d of Object.values(divs)) {
          if (typeof d.amount !== "number" || !(d.amount > 0)) continue;
          if (typeof d.date !== "number") continue;
          // Yahoo stamps TW ex-dates at Taipei midnight; +8h then
          // take the UTC date to land on the Taipei calendar day.
          const iso = new Date((d.date + 8 * 3600) * 1000)
            .toISOString()
            .slice(0, 10);
          out.push({ date: iso, perUnit: d.amount });
        }
        out.sort((a, b) => a.date.localeCompare(b.date));
        return out;
      },
    );
    return value.filter((d) => d.date >= from && d.date <= today);
  } catch {
    const series = await fetchYahooDailySeries(ticker, "Asia/Taipei").catch(
      () => null,
    );
    return (series?.dividends ?? [])
      .filter((d) => d.date >= from && d.date <= today)
      .map((d) => ({ date: d.date, perUnit: d.amount }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
}

export async function loadDividendCashflow(ctx: Ctx): Promise<DivCashflowOut> {
  const db = ctx.db<typeof schema>();
  const today = taipeiNowParts().today;
  const generatedAt = new Date().toISOString();
  const windowStartMonth = divAddMonths(divMonthKey(today), 1);
  const windowEndMonth = divAddMonths(windowStartMonth, 11);
  // Per-view notes are assembled in buildView below (the first
  // line names the selected account's share count).
  const sourceStatuses: DivCashflowOut["sourceStatuses"] = [];

  // --- Holdings per account (synced-checkpoint base + manual
  // trades past each checkpoint, split 帳號一 / 帳號二；合計 =
  // 兩者相加；self-hosted personal-sync bases, same口徑 as the
  // holdings overview) ---
  const tradeRows = await db.select().from(schema.realTrades);
  const accountBases = personalAccountBases(ctx);
  const baseAccount1 = accountBases[0]?.base ?? {};
  const baseAccount2 = accountBases[1]?.base ?? {};
  const symbolSet = new Set<string>([
    ...Object.keys(baseAccount1),
    ...Object.keys(baseAccount2),
    ...tradeRows.map((t) => t.symbol),
  ]);
  const holdingsBase: Array<{
    symbol: string;
    name: string;
    shares: number;
    sharesAccount1: number;
    sharesAccount2: number;
  }> = [];
  for (const symbol of symbolSet) {
    const posAccount1 = adjustPosition(
      baseAccount1[symbol] ?? { shares: 0, avgCost: 0 },
      tradeRows.filter(
        (t) =>
          brokerAccountLabel(t.account) === ACCOUNT_1_LABEL &&
          t.symbol === symbol &&
          t.id > ctx.personal.checkpointThrough(ACCOUNT_1_LABEL, symbol),
      ),
    );
    const posAccount2 = adjustPosition(
      baseAccount2[symbol] ?? { shares: 0, avgCost: 0 },
      tradeRows.filter(
        (t) =>
          brokerAccountLabel(t.account) === ACCOUNT_2_LABEL &&
          t.symbol === symbol &&
          t.id > ctx.personal.checkpointThrough(ACCOUNT_2_LABEL, symbol),
      ),
    );
    const shares = posAccount1.shares + posAccount2.shares;
    if (shares <= 0) continue;
    holdingsBase.push({
      symbol,
      name:
        NAME_BY_SYMBOL.get(symbol) ??
        tradeRows.find((t) => t.symbol === symbol)?.name ??
        symbol,
      shares,
      sharesAccount1: posAccount1.shares,
      sharesAccount2: posAccount2.shares,
    });
  }
  holdingsBase.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const symbols = holdingsBase.map((h) => h.symbol);
  const sharesBySymbol = new Map(holdingsBase.map((h) => [h.symbol, h.shares]));
  const baseBySymbol = new Map(holdingsBase.map((h) => [h.symbol, h]));
  const nameBySymbol = new Map(holdingsBase.map((h) => [h.symbol, h.name]));
  const sharesFor = (symbol: string, account: DivAccountKey): number => {
    const base = baseBySymbol.get(symbol);
    if (!base) return 0;
    return account === "account1"
      ? base.sharesAccount1
      : account === "account2"
        ? base.sharesAccount2
        : base.shares;
  };

  // Reverse post-checkpoint trades from ex-date onwards. Unknown checkpoint
  // history remains an estimate, never a substitute for an actual receipt.
  const eligible=(symbol:string,key:DivAccountKey,exDate:string)=>{
    const rows=tradeRows.filter(t=>t.symbol===symbol && t.id>ctx.personal.checkpointThrough(brokerAccountLabel(t.account),symbol));
    const qty=(account:string,k:DivAccountKey)=>eligibleShares(sharesFor(symbol,k),exDate,rows.filter(t=>brokerAccountLabel(t.account)===account));
    return (key==="account2"?0:qty(ACCOUNT_1_LABEL,"account1"))+(key==="account1"?0:qty(ACCOUNT_2_LABEL,"account2"));
  };

  const [quotes, basics] = await Promise.all([
    latestQuoteBySymbol(ctx).catch(
      () => new Map<string, z.infer<typeof quoteOut>>(),
    ),
    fetchEtfBasics().catch(() => null),
  ]);
  const referenceDay=valuationDay([...quotes.values()].filter(q=>q.symbol!=="o00").map(q=>q.tradeDate));
  await ensureCorporateActions(ctx).catch(() => undefined);
  const splitRows = await db
    .select()
    .from(schema.corporateActions)
    .where(eq(schema.corporateActions.kind, "split"))
    .catch(() => []);
  const splitsBySymbol = new Map<string, Array<{ date: string; ratio: number }>>();
  for (const s of splitRows) {
    if (s.ratio != null && s.ratio > 0) {
      const list = splitsBySymbol.get(s.symbol) ?? [];
      list.push({ date: s.actionDate, ratio: s.ratio });
      splitsBySymbol.set(s.symbol, list);
    }
  }
  const splitAdjust = (symbol: string, date: string, perUnit: number): number => {
    let v = perUnit;
    for (const s of splitsBySymbol.get(symbol) ?? []) {
      if (date < s.date) v /= s.ratio;
    }
    return Math.round(v * 10000) / 10000;
  };

  // --- History ---
  const twt49u = await loadTwt49uHistory(symbols, today);
  sourceStatuses.push({
    label: "證交所 TWT49U 除權除息計算結果表（配息歷史）",
    status: twt49u.error
      ? `抓取失敗（${twt49u.error}），改以 Yahoo 備援`
      : "已取得",
    updatedAt: twt49u.fetchedAt,
  });
  const yahooNeeded = symbols.filter(
    (s) =>
      OTC_SYMBOLS.has(s) ||
      s === "2884" ||
      twt49u.error !== "" ||
      !(twt49u.events[s]?.length),
  );
  const yahooDivs = new Map<string, DivHistoryEvent[]>();
  await mapPool(yahooNeeded, 6, async (symbol) => {
    const ticker = `${symbol}${OTC_SYMBOLS.has(symbol) ? ".TWO" : ".TW"}`;
    yahooDivs.set(symbol, await loadYahooDividendEvents(ticker, today));
  });

  const historyBySymbol = new Map<
    string,
    { events: DivHistoryEvent[]; source: string; note: string }
  >();
  for (const symbol of symbols) {
    const official = (twt49u.events[symbol] ?? []).map((e) => ({
      date: e.date,
      perUnit: splitAdjust(symbol, e.date, e.perUnit),
    }));
    const yahoo = yahooDivs.get(symbol) ?? [];
    if (OTC_SYMBOLS.has(symbol)) {
      historyBySymbol.set(symbol, {
        events: yahoo,
        source: "Yahoo Finance 股利事件（櫃買無除息歷史彙總，備援）",
        note: "上櫃 ETF 無證交所 TWT49U 歷史，金額為 Yahoo 分割還原後數字。",
      });
    } else if (symbol === "2884") {
      historyBySymbol.set(symbol, {
        events: yahoo,
        source: "Yahoo Finance 股利事件（備援）",
        note: "玉山金歷年多為權息，證交所 TWT49U 的權值+息值含股票股利價值、無法拆出現金部分，現金配息改用 Yahoo 還原數字。",
      });
    } else if (official.length > 0) {
      const splitNote = (splitsBySymbol.get(symbol) ?? []).length
        ? "分割前金額已依分割比率還原為目前單位口徑。"
        : "";
      historyBySymbol.set(symbol, {
        events: official,
        source: "證交所 TWT49U 除權除息計算結果表",
        note: splitNote,
      });
    } else if (yahoo.length > 0) {
      historyBySymbol.set(symbol, {
        events: yahoo,
        source: "Yahoo Finance 股利事件（備援）",
        note: twt49u.error
          ? "證交所歷史抓取失敗，暫以 Yahoo 備援。"
          : "證交所 TWT49U 查無此檔除息紀錄，改以 Yahoo 核對。",
      });
    } else {
      historyBySymbol.set(symbol, {
        events: [],
        source: "證交所 TWT49U／Yahoo Finance 皆查無配息紀錄",
        note: "成立以來未配息（或來源無紀錄），不以 0 殖利率冒充。",
      });
    }
  }

  // --- Announced schedule merge ---
  type AnnouncedDraft = {
    symbol: string;
    exDate: string;
    payDate: string;
    perUnit: number | null;
    // Pending distribution notices by the account they name
    // ("blank" = the notice does not name an account, so its gross
    // is the combined figure).
    notices: Partial<
      Record<"account1" | "account2" | "blank", { gross: number; units: number }>
    >;
    sources: string[];
    updatedAt: string;
  };
  const drafts = new Map<string, AnnouncedDraft>();
  const draftFor = (symbol: string, exDate: string): AnnouncedDraft => {
    const key = `${symbol}|${exDate}`;
    let d = drafts.get(key);
    if (!d) {
      d = {
        symbol,
        exDate,
        payDate: "",
        perUnit: null,
        notices: {},
        sources: [],
        updatedAt: "",
      };
      drafts.set(key, d);
    }
    return d;
  };
  const addSource = (d: AnnouncedDraft, label: string, updatedAt: string) => {
    if (!d.sources.includes(label)) d.sources.push(label);
    if (updatedAt && updatedAt > d.updatedAt) d.updatedAt = updatedAt;
  };

  // e添富 (listed ETFs only)
  const listedEtfs = symbols.filter(
    (s) => s.startsWith("00") && !OTC_SYMBOLS.has(s),
  );
  const etfResults = await mapPool(listedEtfs, 6, async (symbol) => ({
    symbol,
    result: await loadEtffortuneDividends(symbol),
  }));
  let etfErrors = 0;
  let etfFetchedAt = "";
  const lagPairsBySymbol = new Map<string, number[]>();
  const addLag = (symbol: string, exDate: string, payDate: string) => {
    if (!exDate || !payDate) return;
    const lag = divDaysBetween(exDate, payDate);
    if (lag < 0 || lag > 90) return;
    const list = lagPairsBySymbol.get(symbol) ?? [];
    list.push(lag);
    lagPairsBySymbol.set(symbol, list);
  };
  for (const { symbol, result } of etfResults) {
    if (result.error) etfErrors += 1;
    if (result.fetchedAt > etfFetchedAt) etfFetchedAt = result.fetchedAt;
    for (const r of result.rows) {
      addLag(symbol, r.exDate, r.payDate);
      if (r.payDate && r.payDate < today) continue;
      if (!r.payDate && r.exDate < addDaysIso(today, -60)) continue;
      const d = draftFor(symbol, r.exDate);
      if (r.payDate) d.payDate = r.payDate;
      if (r.perUnit != null) d.perUnit = r.perUnit;
      addSource(d, "證交所 ETF e添富配息清單", result.fetchedAt);
    }
  }
  sourceStatuses.push({
    label: "證交所 ETF e添富配息清單（上市 ETF 發放日）",
    status:
      etfErrors > 0
        ? `${etfErrors} 檔抓取失敗，顯示存檔資料`
        : "已取得",
    updatedAt: etfFetchedAt,
  });

  // TWSE / TPEx ex-dividend forecast tables (shared cache keys
  // with the calendar refresh — same stored payload, no re-download)
  const forecastSources: Array<{
    label: string;
    load: () => Promise<{ rows: Array<Record<string, string>>; fetchedAt: string }>;
    codeOf: (r: Record<string, string>) => string;
    dateOf: (r: Record<string, string>) => string;
    cashOf: (r: Record<string, string>) => number | null;
  }> = [
    {
      label: "證交所除權除息預告表（TWT48U）",
      load: async () => {
        const { value, fetchedAt } = await cachedDownload(
          "calendar:twt48u",
          "calendar_forecast",
          "證交所 TWT48U 除權除息預告表",
          6 * 60 * 60 * 1000,
          async () =>
            (await fetchJson(TWT48U_ALL_URL, 25000)) as Array<
              Record<string, string>
            >,
        );
        return { rows: value, fetchedAt: new Date(fetchedAt).toISOString() };
      },
      codeOf: (r) => r.Code ?? "",
      dateOf: (r) => (r.Date ? rocToIso(r.Date) : ""),
      cashOf: (r) => parseNum(r.CashDividend),
    },
    {
      label: "櫃買中心除權除息預告表",
      load: async () => {
        const { value, fetchedAt } = await cachedDownload(
          "calendar:tpex-exright",
          "calendar_forecast",
          "櫃買中心除權除息預告表",
          6 * 60 * 60 * 1000,
          async () =>
            (await fetchJson(TPEX_EXRIGHT_URL, 30000)) as Array<
              Record<string, string>
            >,
        );
        return { rows: value, fetchedAt: new Date(fetchedAt).toISOString() };
      },
      codeOf: (r) => r.SecuritiesCompanyCode ?? "",
      dateOf: (r) => (r.ExRrightsExDividendDate ? rocToIso(r.ExRrightsExDividendDate) : ""),
      cashOf: (r) => parseNum(r.CashDividend),
    },
  ];
  for (const src of forecastSources) {
    try {
      const { rows, fetchedAt } = await src.load();
      for (const r of rows) {
        const code = src.codeOf(r);
        if (!sharesBySymbol.has(code)) continue;
        const exDate = src.dateOf(r);
        if (!exDate || exDate < addDaysIso(today, -60)) continue;
        const d = draftFor(code, exDate);
        const cash = src.cashOf(r);
        if (cash != null && cash > 0 && d.perUnit == null) d.perUnit = cash;
        addSource(d, src.label, fetchedAt);
      }
      sourceStatuses.push({ label: src.label, status: "已取得", updatedAt: fetchedAt });
    } catch (err) {
      sourceStatuses.push({
        label: src.label,
        status: `抓取失敗（${err instanceof Error ? err.message : String(err)}）`,
        updatedAt: "",
      });
    }
  }

  // MOPS 投信收益分配公告 (accumulated store)
  try {
    const announcements = await loadMopsAnnouncements(symbols, {
      sinceDate: addDaysIso(today, -180),
      limit: 500,
    });
    let parsedCount = 0;
    for (const a of announcements) {
      if (!/收益分配|除息|股利/.test(a.subject)) continue;
      const parsed = parseMopsDividend(a.body);
      if (!parsed) continue;
      addLag(a.code, parsed.exDate, parsed.payDate);
      if (parsed.payDate && parsed.payDate < today) continue;
      if (!parsed.payDate && parsed.exDate < addDaysIso(today, -60)) continue;
      const d = draftFor(a.code, parsed.exDate);
      if (parsed.payDate && !d.payDate) d.payDate = parsed.payDate;
      if (parsed.perUnit != null && d.perUnit == null) d.perUnit = parsed.perUnit;
      addSource(d, "公開資訊觀測站投信收益分配公告", a.date);
      parsedCount += 1;
    }
    sourceStatuses.push({
      label: "公開資訊觀測站收益分配公告（MOPS 累積庫）",
      status: `已解析 ${parsedCount} 筆持股相關公告`,
      updatedAt: announcements[0]?.date ?? "",
    });
  } catch (err) {
    sourceStatuses.push({
      label: "公開資訊觀測站收益分配公告（MOPS 累積庫）",
      status: `讀取失敗（${err instanceof Error ? err.message : String(err)}）`,
      updatedAt: "",
    });
  }

  // User's own pending distribution notices
  const recordRows = await db
    .select()
    .from(schema.dividendRecords)
    .catch(() => []);
  for (const r of recordRows) {
    addLag(r.symbol, r.exDate, r.payDate);
    if (r.payDate < today) continue;
    if(!nameBySymbol.has(r.symbol))nameBySymbol.set(r.symbol,r.name);
    const d = draftFor(r.symbol, r.exDate);
    d.payDate = r.payDate;
    d.perUnit = r.perUnit;
    const noticeAccount =
      brokerAccountLabel(r.account) === ACCOUNT_1_LABEL
        ? "account1"
        : brokerAccountLabel(r.account) === ACCOUNT_2_LABEL
          ? "account2"
          : "blank";
    d.notices[noticeAccount] = { gross: r.grossAmount, units: r.units };
    addSource(
      d,
      "收益分配通知書紀錄（本站）",
      r.updatedAt instanceof Date ? r.updatedAt.toISOString() : "",
    );
  }

  const globalLag =
    divMedian([...lagPairsBySymbol.values()].flat()) ?? 24;
  const lagFor = (symbol: string): { days: number; basis: string } => {
    const own = divMedian(lagPairsBySymbol.get(symbol) ?? []);
    if (own != null) {
      return {
        days: Math.min(60, Math.max(7, Math.round(own))),
        basis: `入帳月依該檔歷史除息→發放間隔中位數 ${Math.round(own)} 天推估`,
      };
    }
    return {
      days: Math.min(60, Math.max(7, Math.round(globalLag))),
      basis: `入帳月依全部持股歷史除息→發放間隔中位數 ${Math.round(globalLag)} 天推估（該檔無發放日紀錄）`,
    };
  };
  const estimatePerUnit = (symbol: string): number | null => {
    const events = historyBySymbol.get(symbol)?.events ?? [];
    const recent = events.filter((e) => e.date <= today).slice(-4);
    const med = divMedian(recent.map((e) => e.perUnit));
    return med == null ? null : Math.round(med * 1e6) / 1e6;
  };

  // Announced ex-dates per symbol (account-independent; the
  // estimated-slot projection must not duplicate an announced slot
  // in any view).
  const announcedExBySymbol = new Map<string, string[]>();
  for (const d of drafts.values()) {
    const list = announcedExBySymbol.get(d.symbol) ?? [];
    list.push(d.exDate);
    announcedExBySymbol.set(d.symbol, list);
  }

  // Resolve one announced draft's shares/amount/basis for a view.
  // A notice naming this account keeps its own gross/units; a
  // notice naming no account is the combined figure, so split
  // views convert by per-unit × that account's current shares; in
  // the combined view a single-account notice adds the other
  // account's per-unit conversion. Returns null when the symbol is
  // not held in this view and no notice applies to it.
  const resolveAnnounced = (
    d: AnnouncedDraft,
    account: DivAccountKey,
    sharesLabel: string,
  ): { shares: number; amount: number; basis: string } | null => {
    const perUnit = d.perUnit ?? 0;
    const viewShares = eligible(d.symbol, account,d.exDate);
    if (account === "account1" || account === "account2") {
      const notice = d.notices[account];
      if (notice) {
        return {
          shares: notice.units,
          amount: round2(notice.gross),
          basis: "通知書分配金額（稅前毛額）",
        };
      }
      if (viewShares <= 0) return null;
      return {
        shares: viewShares,
        amount: round2(perUnit * viewShares),
        basis: d.notices.blank
          ? `通知書未註明帳戶，依已公告每單位配息 × ${sharesLabel}換算（稅前毛額）`
          : `已公告每單位配息 × ${sharesLabel}（稅前毛額）`,
      };
    }
    const blank = d.notices.blank;
    if (blank) {
      return {
        shares: blank.units,
        amount: round2(blank.gross),
        basis: "通知書分配金額（稅前毛額）",
      };
    }
    const account1Notice = d.notices.account1;
    const account2Notice = d.notices.account2;
    if (account1Notice && account2Notice) {
      return {
        shares: account1Notice.units + account2Notice.units,
        amount: round2(account1Notice.gross + account2Notice.gross),
        basis: "兩帳戶通知書分配金額合計（稅前毛額）",
      };
    }
    const single = account1Notice ?? account2Notice;
    if (single) {
      const otherShares = account1Notice
        ? eligible(d.symbol, "account2",d.exDate)
        : eligible(d.symbol, "account1",d.exDate);
      if (otherShares > 0) {
        return {
          shares: single.units + otherShares,
          amount: round2(single.gross + perUnit * otherShares),
          basis:
            "通知書分配金額＋另一帳戶已公告每單位配息 × 除息前推算股數換算（稅前毛額）",
        };
      }
      return {
        shares: single.units,
        amount: round2(single.gross),
        basis: "通知書分配金額（稅前毛額）",
      };
    }
    if (viewShares <= 0) return null;
    return {
      shares: viewShares,
      amount: round2(perUnit * viewShares),
      basis: `已公告每單位配息 × ${sharesLabel}（稅前毛額）`,
    };
  };

  const buildEvents = (
    account: DivAccountKey,
    sharesLabel: string,
  ): DivCashEvent[] => {
    const events: DivCashEvent[] = [];
    for (const d of drafts.values()) {
      const name = nameBySymbol.get(d.symbol) ?? d.symbol;
      if (d.perUnit != null && d.payDate) {
        const resolved = resolveAnnounced(d, account, sharesLabel);
        if (!resolved) continue;
        events.push({
          symbol: d.symbol,
          name,
          status: "announced",
          exDate: d.exDate,
          exMonthEst: "",
          payDate: d.payDate,
          payMonth: divMonthKey(d.payDate),
          payMonthEstimated: false,
          perUnit: d.perUnit,
          perUnitEstimated: false,
          shares: resolved.shares,
          amount: resolved.amount,
          source: d.sources.join("＋"),
          updatedAt: d.updatedAt,
          basis: resolved.basis,
        });
      } else if (d.perUnit != null) {
        const resolved = resolveAnnounced(d, account, sharesLabel);
        if (!resolved) continue;
        const lag = lagFor(d.symbol);
        const payMonth = divMonthKey(addDaysIso(d.exDate, lag.days));
        events.push({
          symbol: d.symbol,
          name,
          status: "announced_pending_pay",
          exDate: d.exDate,
          exMonthEst: "",
          payDate: null,
          payMonth,
          payMonthEstimated: true,
          perUnit: d.perUnit,
          perUnitEstimated: false,
          shares: resolved.shares,
          amount: resolved.amount,
          source: d.sources.join("＋"),
          updatedAt: d.updatedAt,
          basis: `金額已公告、發放日待公告；${resolved.basis}；${lag.basis}`,
        });
      } else {
        const shares = eligible(d.symbol, account,d.exDate);
        if (shares <= 0) continue;
        const est = estimatePerUnit(d.symbol);
        const lag = lagFor(d.symbol);
        const payDate = d.payDate || null;
        events.push({
          symbol: d.symbol,
          name,
          status: "pending_amount",
          exDate: d.exDate,
          exMonthEst: "",
          payDate,
          payMonth: payDate
            ? divMonthKey(payDate)
            : divMonthKey(addDaysIso(d.exDate, lag.days)),
          payMonthEstimated: !payDate,
          perUnit: est,
          perUnitEstimated: true,
          shares,
          amount: est != null ? round2(est * shares) : null,
          source: d.sources.join("＋"),
          updatedAt: d.updatedAt,
          basis:
            est != null
              ? `除息日已公告、金額待公告；金額依最近至多 4 次實際配息中位數 ${est} 元 × ${sharesLabel}推估${payDate ? "" : `；${lag.basis}`}`
              : "除息日已公告、金額待公告；無歷史配息可推估金額",
        });
      }
    }

    // --- Projected (estimated) slots ---
    for (const symbol of symbols) {
      const shares = sharesFor(symbol, account);
      if (shares <= 0) continue;
      const history = historyBySymbol.get(symbol)?.events ?? [];
      const past = history.filter((e) => e.date <= today);
      if (past.length === 0) continue;
      const est = estimatePerUnit(symbol);
      if (est == null) continue;
      const gaps: number[] = [];
      for (let i = Math.max(1, past.length - 8); i < past.length; i++) {
        const prev = past[i - 1];
        const cur = past[i];
        if (prev && cur) gaps.push(divDaysBetween(prev.date, cur.date));
      }
      const medianGap = divMedian(gaps);
      const candidates = new Set<string>();
      for (const e of past) {
        if (e.date > addDaysIso(today, -365)) {
          candidates.add(divAddMonthsToIso(e.date, 12));
        }
      }
      const last = past[past.length - 1];
      if (last && medianGap != null && medianGap >= 20) {
        let cursor = last.date;
        for (let i = 0; i < 16; i++) {
          cursor = addDaysIso(cursor, Math.round(medianGap));
          if (cursor > addDaysIso(today, 400)) break;
          if (cursor > today) candidates.add(cursor);
        }
      }
      const announcedEx = announcedExBySymbol.get(symbol) ?? [];
      const accepted: string[] = [];
      const lag = lagFor(symbol);
      for (const projEx of [...candidates].sort()) {
        if (projEx <= today) continue;
        const announcedWindow =
          medianGap != null
            ? Math.max(14, Math.min(50, Math.round(medianGap * 0.6)))
            : 50;
        if (
          announcedEx.some(
            (ex) => Math.abs(divDaysBetween(ex, projEx)) <= announcedWindow,
          )
        ) {
          continue;
        }
        const dedupeWindow =
          medianGap != null ? Math.max(10, Math.min(25, medianGap / 2)) : 25;
        if (accepted.some((ex) => Math.abs(divDaysBetween(ex, projEx)) <= dedupeWindow)) {
          continue;
        }
        const payMonth = divMonthKey(addDaysIso(projEx, lag.days));
        if (payMonth < windowStartMonth || payMonth > windowEndMonth) continue;
        accepted.push(projEx);
        events.push({
          symbol,
          name: nameBySymbol.get(symbol) ?? symbol,
          status: "estimated",
          exDate: null,
          exMonthEst: divMonthKey(projEx),
          payDate: null,
          payMonth,
          payMonthEstimated: true,
          perUnit: est,
          perUnitEstimated: true,
          shares,
          amount: round2(est * shares),
          source: historyBySymbol.get(symbol)?.source ?? "",
          updatedAt: generatedAt,
          basis: `未公告・依歷史推估：除息節奏依近 12 個月紀錄投影，金額取最近至多 4 次實際配息中位數 ${est} 元 × ${sharesLabel}；${lag.basis}`,
        });
      }
    }
    return events;
  };

  // --- One account view: months / countdown / holdings / notes,
  // every figure from that account's shares only ---
  const buildView = (def: (typeof DIV_ACCOUNTS)[number]): DivCashflowView => {
    const { key: account, label, sharesLabel } = def;
    const events = buildEvents(account, sharesLabel);
    const notes: string[] = [
      "已公告配息按除息前的股數推算，若同步前交易不完整則以結存估計，通知書優先。",
      `金額皆為稅前毛額（每單位配息 × ${sharesLabel}），未扣所得稅、二代健保補充保費與匯費；實際入帳以收益分配通知書與銀行明細為準。`,
      "帳戶切換：帳號一／帳號二／合計，預設合計；月曆大字金額、明細、長條圖、倒數清單、占比圓餅、近 12 個月與近 3 年配息皆依所選帳戶股數計算，合計檢視以兩帳戶股數相加計算。",
      "已公告、已公告金額但發放日待公告、依歷史推估三者分開顯示與加總，推估不併入已公告的確定數字。依入帳（發放）月份歸月。",
      "推估口徑：依近 12 個月除息節奏投影未來除息時點，金額取最近至多 4 次實際每單位配息的中位數，入帳月以該檔歷史除息→發放間隔中位數推估；配息政策改變時推估會失準。",
    ];

    const months: DivCashflowView["months"] = [];
    for (let i = 0; i < 12; i++) {
      const month = divAddMonths(windowStartMonth, i);
      const monthEvents = events
        .filter((e) => e.payMonth === month)
        .sort(
          (a, b) =>
            (a.payDate ?? `${a.payMonth}-99`).localeCompare(
              b.payDate ?? `${b.payMonth}-99`,
            ) || a.symbol.localeCompare(b.symbol),
        );
      const sum = (statuses: DivCashEvent["status"][]) =>
        round2(
          monthEvents
            .filter((e) => statuses.includes(e.status))
            .reduce((sumAcc, e) => sumAcc + (e.amount ?? 0), 0),
        );
      months.push({
        month,
        label: `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`,
        announced: sum(["announced"]),
        pendingPay: sum(["announced_pending_pay"]),
        estimated: sum(["pending_amount", "estimated"]),
        events: monthEvents,
      });
    }
    const imminent = events.filter(
      (e) =>
        e.status === "announced" &&
        e.payDate != null &&
        e.payDate >= today &&
        e.payMonth < windowStartMonth,
    );
    if (imminent.length > 0) {
      notes.push(
        `本月尚有已公告入帳 ${imminent.length} 筆合計 NT$${Math.round(
          imminent.reduce((sumAcc, e) => sumAcc + (e.amount ?? 0), 0),
        ).toLocaleString("en-US")}（${label}，稅前毛額），列在倒數清單，不併入未來 12 個月月曆。`,
      );
    }

    // Countdown (announced / pending only)
    const countdown = events
      .filter((e) => e.status !== "estimated")
      .filter(
        (e) =>
          (e.exDate != null && e.exDate >= today) ||
          (e.payDate != null && e.payDate >= today) ||
          e.status === "announced_pending_pay",
      )
      .map((e) => ({
        ...e,
        daysToEx: e.exDate ? divDaysBetween(today, e.exDate) : null,
        daysToPay: e.payDate ? divDaysBetween(today, e.payDate) : null,
      }))
      .sort((a, b) => {
        const sortKey = (e: typeof a) =>
          Math.min(
            e.daysToEx != null && e.daysToEx >= 0 ? e.daysToEx : 9999,
            e.daysToPay != null && e.daysToPay >= 0 ? e.daysToPay : 9999,
          );
        return sortKey(a) - sortKey(b);
      })
      .slice(0, 30);

    // Per-holding summary for this account
    const yearNow = Number(today.slice(0, 4));
    const rawHoldings = holdingsBase
      .filter((h) => sharesFor(h.symbol, account) > 0)
      .map((h) => {
        const shares = sharesFor(h.symbol, account);
        const quote = quotes.get(h.symbol);
        const price = quote && sameSession(quote.tradeDate,referenceDay)?quote.latest:null;
        const marketValue = price != null ? round2(price * shares) : null;
        const hist = historyBySymbol.get(h.symbol) ?? {
          events: [],
          source: "",
          note: "",
        };
        const cadence = dividendCadence(
          hist.events.map((e) => ({ date: e.date, cash: e.perUnit })),
          today,
        );
        const perUnit12m = cadence.sum12m;
        const amount12m = round2(perUnit12m * shares);
        const listingDate = basics?.details.get(h.symbol)?.listingDate ?? "";
        const years = [yearNow - 2, yearNow - 1, yearNow].map((year) => {
          const inYear = hist.events.filter(
            (e) => Number(e.date.slice(0, 4)) === year,
          );
          const listedYear = listingDate
            ? Number(listingDate.slice(0, 4))
            : null;
          if (listedYear != null && year < listedYear) {
            return {
              year,
              totalPerUnit: null,
              amount: null,
              count: 0,
              note: `未成立（上市 ${listingDate}）`,
            };
          }
          if (inYear.length === 0) {
            const totalPerUnit = hist.events.length === 0 ? null : 0;
            return {
              year,
              totalPerUnit,
              amount: totalPerUnit == null ? null : 0,
              count: 0,
              note:
                hist.events.length === 0
                  ? "無配息紀錄"
                  : year === yearNow
                    ? "今年至今尚無除息"
                    : "該年無配息",
            };
          }
          const totalPerUnit =
            Math.round(inYear.reduce((sumAcc, e) => sumAcc + e.perUnit, 0) * 10000) /
            10000;
          return {
            year,
            totalPerUnit,
            amount: round2(totalPerUnit * shares),
            count: inYear.length,
            note:
              listedYear === year
                ? `成立當年（上市 ${listingDate}，部分年度）`
                : year === yearNow
                  ? "今年至今"
                  : "",
          };
        });
        const singles = hist.events.map((e) => e.perUnit);
        return {
          symbol: h.symbol,
          name: h.name,
          shares,
          sharesAccount1: h.sharesAccount1,
          sharesAccount2: h.sharesAccount2,
          price,
          priceDate: quote?.tradeDate ?? "",
          marketValue,
          mvSharePct: null as number | null,
          freqLabel:
            hist.events.length === 0 ? "未配息" : cadence.freqLabel,
          count12m: cadence.count12m,
          perUnit12m,
          amount12m,
          rate12mPct:
            price != null && price > 0 && perUnit12m > 0
              ? round2((perUnit12m / price) * 100)
              : null,
          contribSharePct: null as number | null,
          historySource: hist.source,
          listingDate,
          historyNote: hist.note,
          years,
          singleCount: singles.length,
          singleMax: singles.length ? Math.max(...singles) : null,
          singleMin: singles.length ? Math.min(...singles) : null,
          singleMedian: divMedian(singles),
        };
      });
    // Unified missing-quote semantics (P1): total null （不可得）
    // while any holding is unquoted — mvSharePct then null too,
    // never a share of a partial sum presented as the whole.
    const totalMarketValue =
      rawHoldings.length > 0 &&
      rawHoldings.every((h) => h.marketValue != null)
        ? round2(
            rawHoldings.reduce((sumAcc, h) => sumAcc + (h.marketValue ?? 0), 0),
          )
        : null;
    const totalAmount12m = round2(
      rawHoldings.reduce((sumAcc, h) => sumAcc + h.amount12m, 0),
    );
    for (const h of rawHoldings) {
      h.mvSharePct =
        totalMarketValue != null && totalMarketValue > 0 && h.marketValue != null
          ? round2((h.marketValue / totalMarketValue) * 100)
          : null;
      h.contribSharePct =
        totalAmount12m > 0 ? round2((h.amount12m / totalAmount12m) * 100) : null;
    }
    const missingPrice = rawHoldings.filter((h) => h.price == null);
    if (missingPrice.length > 0) {
      notes.push(
        `${missingPrice.map((h) => h.symbol).join("、")} 共用市場快照尚無報價，市值與配息率缺漏，總市值與市值占比不可得（不以有報價持股部分加總為分母）。`,
      );
    }

    return {
      account,
      label,
      totalMarketValue,
      totalAmount12m,
      months,
      countdown,
      holdings: rawHoldings,
      notes,
    };
  };

  const viewByAccount = new Map(DIV_ACCOUNTS.map((def) => [def.key, def]));
  const buildAccountView = (key: DivAccountKey): DivCashflowView => {
    const def = viewByAccount.get(key);
    if (!def) throw new Error(`unknown dividend account view: ${key}`);
    return buildView(def);
  };
  const views = {
    combined: buildAccountView("combined"),
    account1: buildAccountView("account1"),
    account2: buildAccountView("account2"),
  };

  // --- Advanced third-party block (never feeds core numbers) ---
  const moneydjRows = await mapPool(holdingsBase, 6, async (h) => {
    if (!h.symbol.startsWith("00")) {
      return {
        symbol: h.symbol,
        name: h.name,
        beta1y: null,
        beta3y: null,
        note: "個股頁需登入，未抓取",
        fetchedAt: "",
      };
    }
    const r = await loadMoneydjBeta(h.symbol);
    return { symbol: h.symbol, name: h.name, ...r };
  });
  const goodinfoRows = await mapPool(holdingsBase, 6, async (h) => {
    const r = await loadGoodinfoFill(h.symbol);
    return { symbol: h.symbol, name: h.name, ...r };
  });
  const moneydjOk = moneydjRows.filter(
    (r) => r.beta1y != null || r.beta3y != null,
  ).length;
  const goodinfoOk = goodinfoRows.filter(
    (r) => r.fillRatePct != null || r.fillDays != null,
  ).length;

  return {
    ok: true,
    message:
      "股息現金流已載入（帳號一／帳號二／合計三檢視，預設合計，稅前毛額）",
    today,
    generatedAt,
    windowStartMonth,
    windowEndMonth,
    views,
    advanced: {
      moneydj: {
        status:
          moneydjOk > 0
            ? `已取得 ${moneydjOk} 檔 ETF Beta`
            : "抓取失敗或解析不到，Beta 缺漏",
        fetchedAt:
          moneydjRows.map((r) => r.fetchedAt).filter(Boolean).sort().pop() ??
          "",
        rows: moneydjRows.map(({ fetchedAt: _f, ...r }) => r),
      },
      goodinfo: {
        status:
          goodinfoOk > 0
            ? `已取得 ${goodinfoOk} 檔填息資料`
            : "抓取被擋或解析不到，填息資料缺漏",
        fetchedAt:
          goodinfoRows.map((r) => r.fetchedAt).filter(Boolean).sort().pop() ??
          "",
        rows: goodinfoRows.map(({ fetchedAt: _f, ...r }) => r),
      },
    },
    sourceStatuses,
  };
}

// 美國 PCE／GDP 公布對照（今日頁事件組）：前值固定在前端卡片，這裡只
// 存公布後填入的實際值。
export const macroReleaseKey = z.enum(["core-pce-yoy", "gdp-annualized"]);
export const macroReleaseActualsResponse = z.object({
  rows: z.array(
    z.object({
      key: macroReleaseKey,
      actualValue: z.number().nullable(),
      updatedAt: z.string(),
    }),
  ),
});
export const macroReleaseSaveResponse = z.object({
  ok: z.literal(true),
  key: macroReleaseKey,
  actualValue: z.number().nullable(),
});
