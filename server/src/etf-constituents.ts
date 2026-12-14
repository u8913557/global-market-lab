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
//     verified, STOCK group rows with weights_ %.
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

async function fetchCtbc(etfCode: string): Promise<EtfConstituentSnapshot> {
  const base = "https://www.ctbcinvestments.com.tw/API";
  const tokenBody = asRecord(
    await fetchJsonLoose(`${base}/home/AuthToken?token=www.ctbcinvestments.com`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "www.ctbcinvestments.com" }),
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
    ),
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
  const searchDate =
    toIsoDate(str(assetsResult["preDate"])) || taipeiToday().iso;
  const isBond = etfCode.endsWith("B");
  const detail = asRecord(
    await fetchJsonLoose(
      `${base}/${isBond ? "GetETFDetailBondList" : "GetETFDetailStockList"}` +
        `?FundCode=${encodeURIComponent(fundCode)}&SearchDate=${searchDate}`,
      { headers },
    ),
  );
  const items = asArray(detail["result"] ?? detail["data"] ?? detail["Data"]);
  const rows = items.map((item) => {
    const row = asRecord(item);
    return isBond
      ? {
          code: str(row["bondNo"]),
          name: str(row["bondName"]),
          // ntMkval carries the weight % on the bond list.
          weight: num(row["ntMkval"] ?? row["weights"] ?? row["weight"]),
        }
      : {
          code: str(row["stockCode"]),
          name: str(row["stockName"]),
          weight: num(row["weights"] ?? row["weight"]),
        };
  });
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
      // Accept only a page that demonstrably shows this ETF's
      // table — the bare page defaults to another fund.
      if (!text.includes(etfCode)) {
        lastError = "頁面未顯示此 ETF";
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
