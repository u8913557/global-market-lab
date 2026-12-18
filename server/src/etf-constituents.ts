// ETF constituent fetchers for the 持股健檢 card (added
// 2026-12-12). Each held ETF's constituent list comes from its own
// issuer's official site — the same holdings detail the issuer
// publishes for the fund — fetched by refreshEtfConstituents on a
// monthly schedule (plus the card's manual button) and stored in
// etf_constituents. Opening the 持股 page never fetches issuer
// sites; it reads the stored snapshot.
//
// Endpoint shapes were probed live on 2026-12-12:
//   元大 (0050 / 0056 / 00713 / 00679B / 00646): etfapi bridge
//     PCF/Daily — verified, returns FundWeights stock/bond rows
//     with the published weight % and PCF.trandate.
//   復華 (00929, added 2026-12-14 for the ETF 深入區成分股卡):
//     fhtrust api/assets?fundID=ETF21&qDate=YYYY/MM/DD — verified,
//     detail rows with stockid/stockname/prate_addaccint weight %;
//     qDate must be a past business day (today/weekends return a
//     null row), so the fetcher walks back up to 10 days.
//   群益 (00919 / 00927 / 00937B): CFWeb api/etf/buyback by fundId
//     — verified, stocks/bonds rows with weight %, data.pcf.date2
//     is the data date.
//   富邦 (006208 / 00662): websys Assets.aspx HTML — verified,
//     資料日期 line + 股票 table with 權重(%).
//   中信 (00891 / 009800): token flow + ETFHoldingWeight —
//     verified, STOCK group rows with weights_ %. The token is
//     server-side only (see fetchCtbc): AuthToken takes it in the
//     body, ETFHoldingWeight only in the query string upstream, so
//     that URL never reaches the browser or any error message.
//   國泰 (00878 / 00687B): cwapi GetETFDetailStockList /
//     GetETFDetailBondList — shape recovered from the site's JS
//     bundles; the sandbox egress IP was Akamai-blocked (403) at
//     probe time, so this leg is best-effort.
//   大華 (00918): uobam.com.tw/fund/etf/pcf server-rendered page —
//     unreachable from the sandbox at probe time and the fund-
//     selection parameter could not be confirmed; the fetcher
//     tries the plausible parameter forms and only accepts a page
//     that demonstrably shows 00918's table.
//
// Fallback (added 2026-12-12, user request): when the 國泰 or
// 大華 official site cannot be fetched, 00878 / 00687B / 00918
// fall back to CMoney's ETF 持股明細 (the same full holdings list
// its fundholding page renders, probed live 2026-12-12: 00878
// 31 stocks, 00918 30 stocks, 00687B 40 treasury bonds, weights
// summing to ~99–100%). The official site is always tried first
// — production egress may not be blocked even when the sandbox
// is — and every snapshot records its actual source, which the
// card shows per ETF. No other ETF uses the fallback.
//
// Weights are stored exactly as published (% of fund net assets).
// Futures, cash and margin rows are excluded — only stock and
// bond constituents count. Constituent codes are normalised so
// the same security matches across issuers: US tickers lose the
// exchange suffix ("AAPL UQ" / "AAPL US" -> "AAPL", "BRK/B UN" ->
// "BRK/B"), a US ISIN (US + CUSIP + check digit) becomes its
// CUSIP, and a US treasury bond is keyed by coupon + maturity
// parsed from its name ("US TREASURY N/B 4.75% 05/15/2055" and
// "US TREASURY N/B 4.75-2055/05/15" both -> "UST-4.75-2055-05-15")
// because 元大 publishes CUSIPs while CMoney publishes Bloomberg
// ids for the same bonds. Other bond identifiers (XS… ISINs)
// stay as published.

export type EtfConstituentRow = {
  code: string;
  name: string;
  weight: number;
};

export type EtfConstituentSnapshot = {
  etfCode: string;
  issuer: string;
  // Actual source fetched, shown on the card: "<issuer>官網" or
  // "CMoney 持股明細" (fallback for 00878 / 00687B / 00918).
  source: string;
  dataDate: string; // YYYY-MM-DD, the source's own data date
  rows: EtfConstituentRow[];
};

export const ETF_ISSUERS: Array<{ etfCode: string; issuer: string }> = [
  { etfCode: "0050", issuer: "元大投信" },
  { etfCode: "0056", issuer: "元大投信" },
  { etfCode: "00713", issuer: "元大投信" },
  { etfCode: "00929", issuer: "復華投信" },
  { etfCode: "006208", issuer: "富邦投信" },
  { etfCode: "00646", issuer: "元大投信" },
  { etfCode: "00662", issuer: "富邦投信" },
  { etfCode: "00679B", issuer: "元大投信" },
  { etfCode: "00687B", issuer: "國泰投信" },
  { etfCode: "00878", issuer: "國泰投信" },
  { etfCode: "00891", issuer: "中國信託投信" },
  { etfCode: "00918", issuer: "大華銀投信" },
  { etfCode: "00919", issuer: "群益投信" },
  { etfCode: "00927", issuer: "群益投信" },
  { etfCode: "00937B", issuer: "群益投信" },
  { etfCode: "009800", issuer: "中國信託投信" },
];

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 25000,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonLoose(
  url: string,
  init: RequestInit = {},
  timeoutMs = 25000,
): Promise<unknown> {
  const res = await fetchWithTimeout(url, {
    ...init,
    headers: { "User-Agent": UA, ...(init.headers ?? {}) },
  }, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return (await res.json()) as unknown;
}

async function fetchTextLoose(
  url: string,
  init: RequestInit = {},
  timeoutMs = 25000,
): Promise<string> {
  const res = await fetchWithTimeout(
    url,
    {
      ...init,
      headers: { "User-Agent": UA, ...(init.headers ?? {}) },
    },
    timeoutMs,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return await res.text();
}

function asRecord(v: unknown): Record<string, unknown> {
  return v != null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const n = Number.parseFloat(v.replace(/,/g, "").replace(/%$/, "").trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

/** "20261211" | "2026/12/11" | "2026-12-11" -> "2026-12-11"; "" if
 *  unrecognised. */
function toIsoDate(raw: string): string {
  const s = raw.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const slashed = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(s);
  if (slashed) {
    return `${slashed[1]}-${(slashed[2] ?? "").padStart(2, "0")}-${(slashed[3] ?? "").padStart(2, "0")}`;
  }
  return "";
}

function taipeiToday(): { iso: string; slash: string } {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return { iso: `${y}-${m}-${day}`, slash: `${y}/${m}/${day}` };
}

/** Normalise a constituent code so the same security matches
 *  across issuers (see file header). */
export function normaliseConstituentCode(raw: string): string {
  let code = raw.trim().toUpperCase();
  // US ISIN -> CUSIP (chars 3–11), so it matches a bare CUSIP.
  if (/^US[0-9A-Z]{9}\d$/.test(code)) code = code.slice(2, 11);
  // Drop an exchange suffix: "AAPL UQ" / "AAPL US" / "BRK/B UN".
  const spaced = /^(\S+)\s+(UQ|UN|US|UA|KS|TT|JP|HK)$/.exec(code);
  if (spaced?.[1]) code = spaced[1];
  return code;
}

/** Canonical key for a US treasury bond from its published name,
 *  or null when the name is not a treasury. Coupon + maturity
 *  identify the bond across 元大 (CUSIP), 國泰 (ISIN) and CMoney
 *  (Bloomberg id) listings. */
function treasuryKey(name: string): string | null {
  const s = name.trim().toUpperCase();
  if (!s.includes("US TREASURY")) return null;
  // "US TREASURY N/B 4.75% 05/15/2055" (元大)
  const a = /(\d+(?:\.\d+)?)\s*%\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (a) {
    const coupon = String(Number.parseFloat(a[1] ?? ""));
    return `UST-${coupon}-${a[4]}-${(a[2] ?? "").padStart(2, "0")}-${(a[3] ?? "").padStart(2, "0")}`;
  }
  // "US TREASURY N/B 4.75-2055/05/15" (CMoney)
  const b = /(\d+(?:\.\d+)?)\s*-\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(s);
  if (b) {
    const coupon = String(Number.parseFloat(b[1] ?? ""));
    return `UST-${coupon}-${b[2]}-${(b[3] ?? "").padStart(2, "0")}-${(b[4] ?? "").padStart(2, "0")}`;
  }
  return null;
}

function cleanRows(
  rows: Array<{ code: string; name: string; weight: number | null }>,
): EtfConstituentRow[] {
  const byCode = new Map<string, EtfConstituentRow>();
  for (const r of rows) {
    const code = treasuryKey(r.name) ?? normaliseConstituentCode(r.code);
    if (!code || r.weight == null || !(r.weight > 0)) continue;
    const cur = byCode.get(code);
    if (cur) {
      cur.weight += r.weight;
      if (!cur.name && r.name) cur.name = r.name;
    } else {
      byCode.set(code, { code, name: r.name.trim(), weight: r.weight });
    }
  }
  return [...byCode.values()].sort((a, b) => b.weight - a.weight);
}

/** Sanity gate: a real constituent list has several rows and the
 *  published weights add up to most of the fund (the remainder is
 *  cash/futures/margin). Anything else is a wrong page or a
 *  changed format — fail loudly per ETF instead of storing it. */
function validateSnapshot(
  snap: EtfConstituentSnapshot,
): EtfConstituentSnapshot {
  const total = snap.rows.reduce((s, r) => s + r.weight, 0);
  if (snap.rows.length < 5) {
    throw new Error(`${snap.etfCode} 成分股列數過少（${snap.rows.length}）`);
  }
  if (total < 70 || total > 105) {
    throw new Error(
      `${snap.etfCode} 成分股權重合計 ${total.toFixed(1)}%，不在合理範圍`,
    );
  }
  if (!snap.dataDate) {
    throw new Error(`${snap.etfCode} 來源未提供資料日期`);
  }
  return snap;
}

// ---------------------------------------------------------------------------
// 元大投信 — etfapi bridge, PCF/Daily
// ---------------------------------------------------------------------------

async function fetchYuanta(etfCode: string): Promise<EtfConstituentSnapshot> {
  const url =
    "https://etfapi.yuantaetfs.com/ectranslation/api/bridge" +
    `?APIType=ETFAPI&CompanyName=YUANTAFUNDS&PageName=/product/detail/${etfCode}/weights` +
    `&DeviceId=null&FuncId=PCF/Daily&AppName=ETF&Device=3&Platform=ETF&ticker=${etfCode}`;
  const body = asRecord(await fetchJsonLoose(url));
  const pcf = asRecord(body["PCF"]);
  const weights = asRecord(body["FundWeights"]);
  const pick = (key: string) =>
    asArray(weights[key]).map((r) => {
      const row = asRecord(r);
      return {
        code: str(row["code"]),
        name: str(row["name"]) || str(row["ename"]),
        weight: num(row["weights"]),
      };
    });
  return validateSnapshot({
    etfCode,
    issuer: "元大投信",
    source: "元大投信官網",
    dataDate: toIsoDate(str(pcf["trandate"])),
    rows: cleanRows([...pick("StockWeights"), ...pick("BondWeights")]),
  });
}

// ---------------------------------------------------------------------------
// 群益投信 — CFWeb api/etf/buyback
// ---------------------------------------------------------------------------

const CAPITAL_FUND_IDS: Record<string, string> = {
  "00919": "195",
  "00927": "366",
  "00937B": "378",
};

async function fetchCapital(etfCode: string): Promise<EtfConstituentSnapshot> {
  const fundId = CAPITAL_FUND_IDS[etfCode];
  if (!fundId) throw new Error(`${etfCode} 無群益 fundId 對照`);
  const body = asRecord(
    await fetchJsonLoose("https://www.capitalfund.com.tw/CFWeb/api/etf/buyback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fundId }),
    }),
  );
  const data = asRecord(body["data"]);
  const pcf = asRecord(data["pcf"]);
  const stocks = asArray(data["stocks"]).map((r) => {
    const row = asRecord(r);
    return {
      code: str(row["stocNo"]),
      name: str(row["stocName"]),
      weight: num(row["weight"]),
    };
  });
  const bonds = asArray(data["bonds"]).map((r) => {
    const row = asRecord(r);
    return {
      code: str(row["bondNo"]),
      name: str(row["bondName"]),
      weight: num(row["weight"]),
    };
  });
  return validateSnapshot({
    etfCode,
    issuer: "群益投信",
    source: "群益投信官網",
    // date2 is the holdings data date; date1 is the next business
    // day (the PCF basket date).
    dataDate: toIsoDate(str(pcf["date2"])),
    rows: cleanRows([...stocks, ...bonds]),
  });
}

// ---------------------------------------------------------------------------
// 富邦投信 — websys Assets.aspx HTML
// ---------------------------------------------------------------------------

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse an issuer HTML holdings table whose rows are
 *  code / name / shares / amount / weight(%) — the 富邦 and 大華
 *  pages share this shape. Only rows before any 期貨 section are
 *  read, so futures never enter the constituent list. */
function parseHtmlHoldingsTable(html: string): EtfConstituentRow[] {
  // Start at the stock table's header (the word 期貨 also appears
  // in page navigation before the table), then cut at the futures
  // section that follows the stock rows.
  const headerAt = Math.max(html.indexOf("股票代碼"), html.indexOf("股票代號"));
  const fromHeader = headerAt > 0 ? html.slice(headerAt) : html;
  const futuresAt = fromHeader.indexOf("期貨");
  const scope = futuresAt > 0 ? fromHeader.slice(0, futuresAt) : fromHeader;
  const rows: Array<{ code: string; name: string; weight: number | null }> =
    [];
  for (const tr of scope.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...(tr[1] ?? "").matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(
      (c) => stripTags(c[1] ?? ""),
    );
    if (cells.length < 5) continue;
    const [code = "", name = "", , , weightRaw = ""] = cells;
    // Constituent codes: TW 4–6 digit, US ticker, or bond id.
    if (!/^[0-9A-Z][0-9A-Z/.\- ]{0,17}$/i.test(code)) continue;
    if (/代碼|代號/.test(code)) continue;
    const weight = num(weightRaw);
    if (weight == null) continue;
    rows.push({ code, name, weight });
  }
  return cleanRows(rows);
}

async function fetchFubon(etfCode: string): Promise<EtfConstituentSnapshot> {
  const { slash } = taipeiToday();
  const url =
    "https://websys.fsit.com.tw/FubonETF/Trade/Assets.aspx" +
    `?stkId=${etfCode}&ddate=${slash}&lan=TW`;
  const html = await fetchTextLoose(url);
  const dateMatch = /資料日期[:：]?\s*(\d{4}\/\d{1,2}\/\d{1,2})/.exec(
    stripTags(html),
  );
  return validateSnapshot({
    etfCode,
    issuer: "富邦投信",
    source: "富邦投信官網",
    dataDate: toIsoDate(dateMatch?.[1] ?? ""),
    rows: parseHtmlHoldingsTable(html),
  });
}

// ---------------------------------------------------------------------------
// 中國信託投信 — token flow + ETFHoldingWeight
// ---------------------------------------------------------------------------

const CTBC_FIDS: Record<string, string> = {
  "00891": "E0017",
  "009800": "E0032",
};

/** Keep the 中信 token (and any URL carrying it) out of error
 *  messages: refreshEtfConstituents returns per-ETF error text to
 *  the browser, so an upstream/fetch error that embedded the
 *  request URL would put the token in front of the user. Safe
 *  diagnostics (e.g. fetchJsonLoose's host-only HTTP status) pass
 *  through unchanged. */
function sanitiseCtbcError(err: unknown, token: string): Error {
  const message = err instanceof Error ? err.message : String(err);
  const leaks =
    /token=/i.test(message) ||
    (token !== "" &&
      (message.includes(token) ||
        message.includes(encodeURIComponent(token))));
  if (leaks) return new Error("中信投信資料取得失敗");
  return err instanceof Error ? err : new Error(message);
}


async function fetchCtbc(etfCode: string): Promise<EtfConstituentSnapshot> {
  const base = "https://www.ctbcinvestments.com.tw/API";
  // Token transmission (verified live 2026-12-15): AuthToken accepts
  // the site identifier in the request body alone, so no token rides
  // in that URL. ETFHoldingWeight, however, reads the token only
  // from the query string — body-only, Authorization Bearer/raw,
  // X-Auth-Token / X-Token / token headers and cookie variants were
  // all rejected upstream as an invalid token, while a correct
  // query token with no body token succeeded. That call therefore
  // stays server-side only: the token-bearing URL is built here,
  // never returned to the browser, never logged, and errors are
  // sanitised below so it cannot leak through the refresh action's
  // per-ETF error field either.
  const tokenBody = asRecord(
    await fetchJsonLoose(`${base}/home/AuthToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "www.ctbcinvestments.com" }),
    }).catch((err: unknown): never => {
      throw sanitiseCtbcError(err, "");
    }),
  );
  const tokenData = tokenBody["Data"];
  const token =
    typeof tokenData === "string"
      ? tokenData
      : str(asRecord(tokenData)["token"]) || str(tokenBody["token"]);
  if (!token) throw new Error("中信投信 token 取得失敗");
  const fid = CTBC_FIDS[etfCode];
  if (!fid) throw new Error(`${etfCode} 無中信 FID 對照`);
  const { slash } = taipeiToday();
  const body = asRecord(
    await fetchJsonLoose(
      `${base}/etf/ETFHoldingWeight?token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, FID: fid, StartDate: slash }),
      },
    ).catch((err: unknown): never => {
      throw sanitiseCtbcError(err, token);
    }),
  );
  const data = asRecord(body["Data"] ?? body["data"]);
  const fundAssets = asArray(data["FundAssets"]).map(asRecord);
  const first = fundAssets[0] ?? {};
  const dataDate = toIsoDate(
    str(first["資料日期"]) || str(first["dataDate"]) || str(first["DataDate"]),
  );
  const detail = asArray(data["FundAssetsDetail"]).map(asRecord);
  const rows: Array<{ code: string; name: string; weight: number | null }> =
    [];
  for (const group of detail) {
    const kind = str(
      group["Code"] ?? group["type"] ?? group["Type"] ?? group["kind"],
    ).toUpperCase();
    // Only the STOCK group counts; FUTURE / MARGIN / CASH groups
    // are excluded. When a group carries no kind label, its rows
    // are accepted only if they look like securities (code +
    // weight), which the validation gate then checks in total.
    if (kind && kind !== "STOCK" && kind !== "BOND") continue;
    const items = asArray(
      group["Data"] ?? group["items"] ?? group["Items"] ?? group["details"],
    );
    for (const item of items) {
      const row = asRecord(item);
      rows.push({
        code: str(row["code_"] ?? row["code"]),
        name: str(row["name_"] ?? row["name"]),
        weight: num(row["weights_"] ?? row["weights"] ?? row["weight"]),
      });
    }
  }
  return validateSnapshot({
    etfCode,
    issuer: "中國信託投信",
    source: "中國信託投信官網",
    dataDate,
    rows: cleanRows(rows),
  });
}

// ---------------------------------------------------------------------------
// 國泰投信 — cwapi (best-effort; Akamai may block some egress IPs)
// ---------------------------------------------------------------------------

async function fetchCathay(etfCode: string): Promise<EtfConstituentSnapshot> {
  const base = "https://cwapi.cathaysite.com.tw/api/ETF";
  const headers = {
    Referer: `https://www.cathaysite.com.tw/ETF/detail?stockCode=${etfCode}`,
    Origin: "https://www.cathaysite.com.tw",
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-TW,zh;q=0.9",
  };
  // FundCode is the issuer-internal code; resolve it from the
  // stock code instead of hard-coding (00878 = CN at probe time).
  let fundCode = etfCode === "00878" ? "CN" : "";
  try {
    const list = asRecord(
      await fetchJsonLoose(`${base}/GetRealTimeEstimateNavList`, { headers }),
    );
    const items = asArray(list["result"] ?? list["data"] ?? list["Data"]);
    for (const item of items) {
      const row = asRecord(item);
      if (str(row["stockCode"]) === etfCode && str(row["fundCode"])) {
        fundCode = str(row["fundCode"]);
        break;
      }
    }
  } catch {
    // Fall through with the known code; the detail call below
    // surfaces the real failure.
  }
  if (!fundCode) throw new Error(`${etfCode} 國泰 fundCode 無法解析`);
  const assets = asRecord(
    await fetchJsonLoose(
      `${base}/GetETFAssets?FundCode=${encodeURIComponent(fundCode)}`,
      { headers },
    ),
  );
  const assetsResult = asRecord(assets["result"] ?? assets["data"]);
  // preDate is the source's own data date. Never substitute today
  // when it is missing: the holdings may be older, and stamping
  // them with today would misstate the card's 資料日期 and distort
  // snapshot comparison. Throw so the CMoney fallback / a retry
  // handles it instead.
  const searchDate = toIsoDate(str(assetsResult["preDate"]));
  if (!searchDate) {
    throw new Error(
      `${etfCode} 國泰 GetETFAssets 未提供 preDate（資料日期），不以今天頂替`,
    );
  }
  const isBond = etfCode.endsWith("B");
  const detail = asRecord(
    await fetchJsonLoose(
      `${base}/${isBond ? "GetETFDetailBondList" : "GetETFDetailStockList"}` +
        `?FundCode=${encodeURIComponent(fundCode)}&SearchDate=${searchDate}`,
      { headers },
    ),
  );
  const items = asArray(detail["result"] ?? detail["data"] ?? detail["Data"]);
  const records = items.map(asRecord);
  let rows: Array<{ code: string; name: string; weight: number | null }>;
  if (!isBond) {
    rows = records.map((row) => ({
      code: str(row["stockCode"]),
      name: str(row["stockName"]),
      weight: num(row["weights"] ?? row["weight"]),
    }));
  } else {
    // UNVERIFIED ASSUMPTION: ntMkval is taken to carry the
    // weight % on the bond list. This shape was recovered from
    // the site's JS bundles and the sandbox egress was
    // Akamai-blocked, so it has never been confirmed against a
    // live response — "ntMkval" could as plausibly be a market
    // value amount. validateSnapshot's 70–105 total check
    // catches a raw amount, but not a scaled amount that lands
    // in range, so cross-check the assumption against the other
    // fields in this same detail response before trusting it:
    //   1. An explicit weights/weight field, when present, must
    //      agree with ntMkval row by row; if ntMkval's total is
    //      out of weight range but the explicit field's is in
    //      range, the explicit field is the weight and is used.
    //   2. Another market-value field (*mkval* besides the one
    //      used), when present, must be proportional to the
    //      assumed weight across rows (weight = value / total).
    // Any failure throws naming the ntMkval assumption — the
    // key wording stays within the first 60 chars because
    // withCmoneyFallback truncates the official error there —
    // and the CMoney fallback supplies the snapshot instead of
    // storing a possibly-wrong quantity as weight %.
    const fieldTotal = (field: string): number =>
      records.reduce((s, r) => {
        const v = num(r[field]);
        return v != null && v > 0 ? s + v : s;
      }, 0);
    const explicitField =
      ["weights", "weight"].find((f) =>
        records.some((r) => num(r[f]) != null),
      ) ?? null;
    let weightField =
      records.some((r) => num(r["ntMkval"]) != null)
        ? "ntMkval"
        : explicitField;
    if (records.length >= 5 && weightField) {
      // Mirror the original per-row fallback (ntMkval, else
      // weights/weight) so a row missing ntMkval still counts
      // the way it did before this cross-check existed.
      const total =
        weightField === "ntMkval"
          ? records.reduce((s, r) => {
              const v = num(r["ntMkval"] ?? r["weights"] ?? r["weight"]);
              return v != null && v > 0 ? s + v : s;
            }, 0)
          : fieldTotal(weightField);
      const inWeightRange = (t: number) => t >= 70 && t <= 105;
      if (!inWeightRange(total)) {
        if (
          explicitField &&
          explicitField !== weightField &&
          inWeightRange(fieldTotal(explicitField))
        ) {
          // Cross-validation resolves it: ntMkval is not the
          // weight (likely a market value), the explicit field
          // is. Use the explicit field.
          weightField = explicitField;
        } else {
          // Name the failed assumption, and list any other
          // numeric fields whose total does look like a weight
          // total, so the next probe knows where to look.
          const candidates = [
            ...new Set(records.flatMap((r) => Object.keys(r))),
          ]
            .filter((f) => f !== weightField)
            .map((f) => ({ f, t: fieldTotal(f) }))
            .filter(({ t }) => inWeightRange(t))
            .map(({ f, t }) => `${f}=${t.toFixed(1)}`);
          throw new Error(
            `${etfCode} 國泰 ${weightField} 權重%假設失效（合計 ${total.toFixed(1)}，非 70–105，疑為市值金額）` +
              `；GetETFDetailBondList 其他欄位合計落在 70–105 者：${
                candidates.length > 0 ? candidates.join("、") : "無"
              }`,
          );
        }
      }
      if (explicitField && explicitField !== weightField) {
        // Both totals look like weights but they disagree row by
        // row: one of them is some other quantity that happens
        // to sum in range, and there is no way to tell which.
        const maxDiff = Math.max(
          ...records.map((r) => {
            const a = num(r[weightField ?? ""]);
            const b = num(r[explicitField]);
            return a != null && b != null ? Math.abs(a - b) : 0;
          }),
        );
        if (maxDiff > 0.5) {
          throw new Error(
            `${etfCode} 國泰 ${weightField} 權重%假設可疑（與 ${explicitField} 逐列最大差 ${maxDiff.toFixed(2)} 個百分點，無法分辨何者為權重）`,
          );
        }
      }
      const valueField = [
        ...new Set(records.flatMap((r) => Object.keys(r))),
      ].find(
        (f) =>
          f !== weightField &&
          /mkval|market_?value/i.test(f) &&
          records.filter((r) => (num(r[f]) ?? 0) > 0).length >=
            Math.ceil(records.length / 2),
      );
      if (valueField) {
        const ratios = records
          .map((r) => {
            const w = num(r[weightField ?? ""]);
            const v = num(r[valueField]);
            return w != null && w > 0 && v != null && v > 0 ? w / v : null;
          })
          .filter((x): x is number => x != null);
        if (ratios.length >= 5) {
          const spread = Math.max(...ratios) / Math.min(...ratios);
          if (spread > 4) {
            throw new Error(
              `${etfCode} 國泰 ${weightField} 權重%假設可疑（與市值欄位 ${valueField} 不成比例，比值最大差 ${spread.toFixed(1)} 倍）`,
            );
          }
        }
      }
    }
    rows = records.map((row) => ({
      code: str(row["bondNo"]),
      name: str(row["bondName"]),
      weight:
        weightField === "ntMkval"
          ? num(row["ntMkval"] ?? row["weights"] ?? row["weight"])
          : weightField
            ? num(row[weightField])
            : null,
    }));
  }
  return validateSnapshot({
    etfCode,
    issuer: "國泰投信",
    source: "國泰投信官網",
    dataDate: searchDate,
    rows: cleanRows(rows),
  });
}

// ---------------------------------------------------------------------------
// 大華銀投信 — uobam PCF page (best-effort; see header note)
// ---------------------------------------------------------------------------

// Distinctive fund-name fragments per ETF, for pages that title
// the fund by name without printing its code. 00918 is the only
// 大華 ETF fetched here.
const UOB_FUND_NAME_FRAGMENTS: Record<string, string[]> = {
  "00918": ["優利高填息30", "優利高填息"],
};


/** Does this page demonstrably present `etfCode`'s own fund —
 *  as opposed to merely mentioning the code somewhere in the
 *  body? A default-fund page, a fund-list page, or another
 *  fund's page can all mention 00918 in passing (nav, dropdown,
 *  related-fund links) while the holdings table on it belongs to
 *  a different fund, and validateSnapshot cannot tell a
 *  well-formed table for the wrong fund from the right one. So
 *  acceptance requires the code (or the fund's distinctive name)
 *  in a position that identifies the page's fund: the document
 *  title, a heading / table caption, an immediately-labelled
 *  基金代號 / 基金名稱 field, the selected option of the fund
 *  picker, or a short active/current nav item. Anything else is
 *  rejected and the next candidate URL is tried; if none match,
 *  the CMoney fallback supplies the snapshot instead. */
function uobPageMatchesEtf(html: string, etfCode: string): boolean {
  const fragments = UOB_FUND_NAME_FRAGMENTS[etfCode] ?? [];
  const codeToken = new RegExp(
    `(?<![0-9A-Za-z])${etfCode}(?![0-9A-Za-z])`,
  );
  // A title / heading / nav item naming several ETFs is a list or
  // comparison, not this fund's own page — even if 00918 is one
  // of the codes it names.
  const namesOtherEtf = (text: string): boolean =>
    [...text.matchAll(/(?<![0-9A-Za-z])0\d{3,5}[A-Z]?(?![0-9A-Za-z])/g)].some(
      (m) => m[0] !== etfCode,
    );
  const identifiesFund = (text: string): boolean =>
    !namesOtherEtf(text) &&
    (codeToken.test(text) || fragments.some((f) => text.includes(f)));

  // Document title, headings and table captions name the page's
  // own fund.
  for (const m of html.matchAll(
    /<(?:title|h1|h2|h3|caption)\b[^>]*>([\s\S]*?)<\/(?:title|h1|h2|h3|caption)>/gi,
  )) {
    if (identifiesFund(stripTags(m[1] ?? ""))) return true;
  }

  // The selected option of a fund picker is the fund the page is
  // showing; unselected options are just the other funds on
  // offer, so only the selected one's text / value counts.
  for (const m of html.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
    const attrs = m[1] ?? "";
    if (!/\bselected\b/i.test(attrs)) continue;
    const value = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? "";
    if (codeToken.test(value) || identifiesFund(stripTags(m[2] ?? ""))) {
      return true;
    }
  }

  // A short active/current item (nav or tab) naming the fund.
  // The length cap keeps a container that merely wraps a whole
  // fund list from counting.
  for (const m of html.matchAll(
    /<([a-z][a-z0-9]*)\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:active|current|selected)\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi,
  )) {
    const text = stripTags(m[2] ?? "");
    if (text.length <= 60 && identifiesFund(text)) return true;
  }

  // Labelled identity fields, in the two shapes that cannot be a
  // fund-list table header followed by its first row (where
  // 基金名稱 is immediately followed by that row's code):
  // a colon after the label (基金代號：00918), or the label in
  // its own table / definition-list cell with the value in the
  // adjacent cell of the same row.
  const text = stripTags(html);
  const nameAlt = fragments.map((f) => `(?:大華銀?)?${f}`).join("|");
  const colonLabelled = new RegExp(
    `(?:基金|ETF|股票|證券)(?:代號|代碼)\\s*[:：]\\s*${etfCode}(?![0-9A-Za-z])` +
      `|(?:基金|ETF)(?:名稱|簡稱|全稱)\\s*[:：]\\s*(?:${etfCode}(?![0-9A-Za-z])${nameAlt ? `|${nameAlt}` : ""})`,
  );
  if (colonLabelled.test(text)) return true;
  for (const m of html.matchAll(
    /<(?:td|th|dt)\b[^>]*>\s*(?:基金|ETF|股票|證券)(代號|代碼|名稱|簡稱|全稱)\s*[:：]?\s*<\/(?:td|th|dt)>\s*<(?:td|th|dd)\b[^>]*>([\s\S]*?)<\/(?:td|th|dd)>/gi,
  )) {
    const value = stripTags(m[2] ?? "");
    const isCodeLabel = m[1] === "代號" || m[1] === "代碼";
    if (isCodeLabel ? value.startsWith(etfCode) : identifiesFund(value)) {
      return true;
    }
  }
  return false;
}


async function fetchUob(etfCode: string): Promise<EtfConstituentSnapshot> {
  const candidates = [
    `https://www.uobam.com.tw/fund/etf/pcf?code=${etfCode}`,
    `https://www.uobam.com.tw/fund/etf/pcf?fundCode=${etfCode}`,
    `https://www.uobam.com.tw/fund/etf/pcf?etfCode=${etfCode}`,
    `https://www.uobam.com.tw/fund/etf/pcf/${etfCode}`,
    "https://www.uobam.com.tw/fund/etf/pcf",
  ];
  let lastError = "";
  for (const url of candidates) {
    try {
      const html = await fetchTextLoose(url, {}, 12000);
      const text = stripTags(html);
      // Accept only a page whose title / fund name identifies
      // this ETF (see uobPageMatchesEtf) — a page that merely
      // mentions the code in its body may be showing another
      // fund's table, and the bare page defaults to another fund.
      if (!uobPageMatchesEtf(html, etfCode)) {
        lastError = "頁面標題／基金名稱未對應此 ETF";
        continue;
      }
      const dateMatch = /資料日期[:：]?\s*(\d{4}[/-]\d{1,2}[/-]\d{1,2})/.exec(text);
      return validateSnapshot({
        etfCode,
        issuer: "大華銀投信",
        source: "大華銀投信官網",
        dataDate: toIsoDate(dateMatch?.[1] ?? ""),
        rows: parseHtmlHoldingsTable(html),
      });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      lastError = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed/i.test(raw)
        ? "官網連線中斷"
        : raw.slice(0, 80);
    }
  }
  throw new Error(`大華銀投信官網無法取得 ${etfCode} 成分股（${lastError}）`);
}

// ---------------------------------------------------------------------------
// CMoney ETF 持股明細 — fallback for 00878 / 00687B / 00918 only,
// when the issuer's official site cannot be fetched (國泰 Akamai
// 403 / 大華連線中斷， probed 2026-12-12). This is the full
// holdings list behind https://www.cmoney.tw/etf/tw/<CODE>/
// fundholding: the page SSR embeds a guest access token, and its
// shareholding table comes from the customReport dtno endpoint
// (Dtno 59449513, MajorTable M722) as 日期 / 標的代號 / 標的名稱 /
// 權重(%) / 持有數 / 單位 rows. The dtno.cmoney.tw host is used
// directly: the www.cmoney.tw/api proxy resets the connection
// for this POST from the server runtime (probed 2026-12-12).
// Cash, margin and payables rows
// carry no weight; the 台股期貨 row (e.g. 00878's 202612TX) is
// excluded like every other futures row.
// ---------------------------------------------------------------------------

async function fetchCmoney(etfCode: string): Promise<EtfConstituentSnapshot> {
  const pageUrl = `https://www.cmoney.tw/etf/tw/${etfCode}/fundholding`;
  const html = await fetchTextLoose(pageUrl);
  const token = /tokens:\{at:"([^"]+)"/.exec(html)?.[1];
  if (!token) throw new Error("CMoney 持股明細頁未提供訪客權杖");
  const body = asRecord(
    await fetchJsonLoose(
      "https://dtno.cmoney.tw/app/v2/dtno/JsonCsv",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          Referer: pageUrl,
        },
        body: JSON.stringify({
          Dtno: 59449513,
          Params:
            `AssignID=${etfCode};MTPeriod=0;DTMode=0;DTRange=1;` +
            "DTOrder=1;MajorTable=M722;",
          FilterNo: "0",
        }),
      },
    ),
  );
  const columns = Object.keys(asRecord(body["columns"]));
  const dateAt = columns.indexOf("日期");
  const codeAt = columns.indexOf("標的代號");
  const nameAt = columns.indexOf("標的名稱");
  const weightAt = columns.indexOf("權重(%)");
  if (dateAt < 0 || codeAt < 0 || nameAt < 0 || weightAt < 0) {
    throw new Error("CMoney 持股明細欄位格式已變更");
  }
  const rows: Array<{ code: string; name: string; weight: number | null }> =
    [];
  let dataDate = "";
  for (const raw of asArray(body["rows"])) {
    const cells = asArray(raw);
    const code = str(cells[codeAt]);
    const name = str(cells[nameAt]);
    const weight = num(cells[weightAt]);
    const rowDate = toIsoDate(str(cells[dateAt]));
    if (rowDate > dataDate) dataDate = rowDate;
    // Cash / margin / payables rows have no weight; futures rows
    // (台股期貨， codes like 202612TX) never count as constituents.
    if (weight == null) continue;
    if (name.includes("期貨") || /^\d{6}TX$/.test(code)) continue;
    if (/^(C_|M_|PFUR_|B_)/.test(code)) continue;
    rows.push({ code, name, weight });
  }
  const issuer =
    ETF_ISSUERS.find((e) => e.etfCode === etfCode)?.issuer ?? "";
  return validateSnapshot({
    etfCode,
    issuer,
    source: "CMoney 持股明細",
    dataDate,
    rows: cleanRows(rows),
  });
}

/** Official issuer site first; CMoney 持股明細 only when the
 *  official fetch fails. The stored source label says which one
 *  actually supplied the snapshot. */
function withCmoneyFallback(
  official: (etfCode: string) => Promise<EtfConstituentSnapshot>,
): (etfCode: string) => Promise<EtfConstituentSnapshot> {
  return async (etfCode) => {
    try {
      return await official(etfCode);
    } catch (officialError) {
      try {
        return await fetchCmoney(etfCode);
      } catch (fallbackError) {
        const officialMsg =
          officialError instanceof Error
            ? officialError.message
            : String(officialError);
        const fallbackMsg =
          fallbackError instanceof Error
            ? fallbackError.message
            : String(fallbackError);
        throw new Error(
          `${etfCode} 官網與 CMoney 持股明細皆無法取得（官網：${officialMsg.slice(0, 60)}；CMoney：${fallbackMsg.slice(0, 60)}）`,
        );
      }
    }
  };
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 復華投信 — api/assets (00929)
// ---------------------------------------------------------------------------

const FUHWA_FUND_IDS: Record<string, string> = {
  "00929": "ETF21",
};

async function fetchFuhwa(etfCode: string): Promise<EtfConstituentSnapshot> {
  const fundId = FUHWA_FUND_IDS[etfCode];
  if (!fundId) throw new Error(`${etfCode} 無復華 fundID 對照`);
  // qDate must be a past business day; today and non-business days
  // return a single all-null row, so walk back until a real
  // snapshot appears (bounded).
  for (let back = 0; back <= 10; back++) {
    const d = new Date(Date.now() + 8 * 60 * 60 * 1000 - back * 86400000);
    const qDate = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
    const body = asRecord(
      await fetchJsonLoose(
        `https://www.fhtrust.com.tw/api/assets?fundID=${fundId}` +
          `&qDate=${encodeURIComponent(qDate)}`,
        { headers: { Referer: "https://www.fhtrust.com.tw/" } },
      ),
    );
    const first = asRecord(asArray(body["result"])[0]);
    if (str(first["etf002"]) !== etfCode) continue;
    const rows = asArray(first["detail"])
      .map(asRecord)
      .filter((r) => {
        const kind = str(r["ftype"]);
        return kind === "股票" || kind === "債券";
      })
      .map((r) => ({
        code: str(r["stockid"]),
        name: str(r["stockname"]),
        weight: num(r["prate_addaccint"]),
      }));
    return validateSnapshot({
      etfCode,
      issuer: "復華投信",
      source: "復華投信官網",
      dataDate: toIsoDate(str(first["dDate"])),
      rows: cleanRows(rows),
    });
  }
  throw new Error(`復華投信官網近 10 日無 ${etfCode} 成分股資料`);
}

const FETCHERS: Record<string, (etfCode: string) => Promise<EtfConstituentSnapshot>> = {
  "0050": fetchYuanta,
  "0056": fetchYuanta,
  "00713": fetchYuanta,
  "00929": fetchFuhwa,
  "00646": fetchYuanta,
  "00679B": fetchYuanta,
  "006208": fetchFubon,
  "00662": fetchFubon,
  "00878": withCmoneyFallback(fetchCathay),
  "00687B": withCmoneyFallback(fetchCathay),
  "00919": fetchCapital,
  "00927": fetchCapital,
  "00937B": fetchCapital,
  "00918": withCmoneyFallback(fetchUob),
  "00891": fetchCtbc,
  "009800": fetchCtbc,
};

export async function fetchEtfConstituents(
  etfCode: string,
): Promise<EtfConstituentSnapshot> {
  const fetcher = FETCHERS[etfCode];
  if (!fetcher) throw new Error(`${etfCode} 無對應投信來源`);
  return fetcher(etfCode);
}
