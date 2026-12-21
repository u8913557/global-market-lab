// ETF 分類標籤 (added 2026-12-21, user request: ETF 分類＋卡片頁).
//
// The exchanges publish no category field for ETFs, so tags are
// derived here from the fund's own published facts, in this order
// of authority:
//   1. TWSE t187ap47_L 基金類型 (active / leveraged-inverse /
//      futures / foreign-component are stated there directly);
//   2. the code suffix convention (A = 主動式股票， D = 主動式
//      債券， L/R = 槓桿/反向， B = 債券， U = 期貨） as a
//      cross-check when the basics file is unreachable;
//   3. the fund short name + tracked-index name keywords
//      （高股息 / 美股型 / 市值型 / 債券 / 海外 / 主題）;
//   4. 月配息 is NOT a name guess: it comes from the fund's actual
//      ex-dividend cadence in TWSE TWT49U (see dividendCadence).
//
// Tags are multi-label on purpose: a monthly-paying US high-
// dividend active ETF honestly carries 主動式＋高股息＋月配息＋
// 美股型 at once, and the pills filter by any one tag. A fund
// that matches nothing gets NO tag and surfaces under 未歸類 —
// newly listed ETFs land there visibly instead of being forced
// into a bucket. When a fund's name/index does not reveal its
// bucket, add it to ETF_TAG_OVERRIDES below with the reason;
// that table is the maintainable classification record.

export const ETF_CATEGORIES = [
  "市值型",
  "高股息",
  "月配息",
  "美股型",
  "主動式",
  "槓桿反向",
  "債券",
  "海外",
  "主題",
  "期貨",
] as const;

export type EtfCategory = (typeof ETF_CATEGORIES)[number];

/** Manual classification record for funds whose name/index name
 *  does not carry the keyword their bucket needs. Keep the
 *  reason next to each entry; delete an entry when the fund is
 *  renamed so the keyword rules classify it on their own. */
export const ETF_TAG_OVERRIDES: Record<string, EtfCategory[]> = {
  // 台商收成指數：台商主題，非市值型也非美股型（指數名含 S&P
  // 只是編製商）。
  "0054": ["主題"],
  // 臺灣發達指數：市值前段的廣基指數。
  "0058": ["市值型"],
  // 未含電子股50：廣基市值指數（排除電子股）。
  "0060": ["市值型"],
  // 滬深300 連結式：中國市場，海外。
  "0061": ["海外"],
  // 藍籌30：大型權值股廣基指數。
  "00690": ["市值型"],
  // 臺灣工業菁英30：工業主題。
  "00728": ["主題"],
  // 臺灣晶圓製造指數：半導體主題。
  "00913": ["主題"],
  // 護城河概念優選50：因子主題。
  "009808": ["主題"],
  // 東證股價總報酬指數連結式：日本市場，海外。
  "009812": ["海外"],
  // 特選臺灣TOP 50：市值前段廣基指數。
  "009816": ["市值型"],
};

export type EtfClassInput = {
  code: string;
  name: string;
  /** t187ap47_L 標的指數/追蹤指數名稱 ("" when unknown/active). */
  indexName: string;
  /** t187ap47_L 基金類型 ("" when the basics file is missing). */
  fundType: string;
  /** True when the actual ex-dividend cadence is monthly. */
  monthlyDividend: boolean;
};

function clean(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&#174;/g, "")
    .replace(/®/g, "")
    .trim();
}

const HIGH_DIVIDEND_RE = /高股息|高息|優息|股息|股利|高填息/;
const US_EQUITY_RE =
  /美國|標普500|標普科技|S&P ?500|NASDAQ|那斯達克|道瓊(?!斯台灣)|費城|羅素|FANG|北美|US高息|MAG7/i;
const NON_US_REGION_RE =
  /全球|世界|亞太|新興|中國|日本|日經|印度|越南|歐洲|韓國|滬深|上証|深証|A50|東證|台商/;
const MARKET_CAP_INDEX_RE =
  /臺灣50|台灣50|領袖50|精彩50|富櫃50|中型100|MSCI臺灣指數|MSCI台灣指數|公司治理100|臺灣永續指數|發行量加權股價指數/;
// Sector/theme keywords. Generic factor words （精選/價值/成長/
// 動能/等權/低波） are deliberately absent: they describe index
// construction, not a theme, and would tag half the 高股息 shelf
// as 主題. ESG/永續/低碳 count as 主題 only for non-高股息 funds
// (an ESG high-dividend fund's shelf is 高股息）.
const THEME_SECTOR_RE =
  /半導體|晶圓|科技|電動車|生技|綠能|機器人|雲端|資安|元宇宙|區塊鏈|太空|軍工|國防|航運|鋼鐵|塑化|水泥|紡織|營建|觀光|醫療|健康|消費|食品|金融|傳產|零售|娛樂|遊戲|運動|水資源|基礎建設|不動產|REIT|AI|5G/i;
const THEME_ESG_RE = /ESG|永續|低碳|淨零|氣候/i;
// Factor-construction words: only a 主題 signal when the fund has
// no equity shelf yet （高股息/美股型/市值型）, so 動能高息 stays
// 高股息-only while 旗艦動能50 lands in 主題 instead of 未歸類.
const THEME_FACTOR_RE =
  /動能|智慧|智能|Smart|旗艦|龍頭|IC設計|內需|小資|優選|多因子|等權/i;
const FOREIGN_INDEX_RE =
  /日本|日經|東證|印度|越南|中國|滬深|上証|深証|A50|韓國|KOSPI|歐洲|全球|世界|新興|亞太|美國|美債|美元|澳洲/;

/** Classify one listed ETF into its tags (possibly empty =
 *  未歸類）. Pure function of the published facts above. */
export function classifyEtf(input: EtfClassInput): EtfCategory[] {
  const override = ETF_TAG_OVERRIDES[input.code];
  const name = clean(input.name);
  const indexName = clean(input.indexName);
  const fundType = clean(input.fundType);
  const text = `${name} ${indexName}`;
  const tags = new Set<EtfCategory>(override ?? []);

  const isActive =
    fundType.includes("主動式") || /[AD]$/.test(input.code);
  const isLeveraged =
    fundType.includes("槓桿") ||
    fundType.includes("反向") ||
    /[LR]$/.test(input.code);
  const isFutures =
    fundType.includes("期貨") || input.code.endsWith("U");
  const isBond =
    input.code.endsWith("B") ||
    fundType.includes("債券") ||
    /債/.test(name) ||
    /債券|公債|公司債|投等債|非投等債/.test(indexName);
  const isForeign =
    fundType.includes("國外") ||
    fundType.includes("境外") ||
    FOREIGN_INDEX_RE.test(text);

  if (isFutures) tags.add("期貨");
  if (isActive) tags.add("主動式");
  if (isLeveraged) tags.add("槓桿反向");
  if (isBond) tags.add("債券");
  if (isForeign) tags.add("海外");
  if (input.monthlyDividend) tags.add("月配息");

  // Equity-style buckets never apply to bond / futures funds:
  // a 非投等債 index name containing 優息 is not a 高股息 equity
  // fund, and S&P 黃金期貨 is not 美股型.
  if (!isBond && !isFutures) {
    if (HIGH_DIVIDEND_RE.test(text)) tags.add("高股息");
    if (
      US_EQUITY_RE.test(text) &&
      !NON_US_REGION_RE.test(name) &&
      !/黃金|石油|原油|白銀|銅|黃豆|商品/.test(name)
    ) {
      tags.add("美股型");
    }
    // 市值型 = broad domestic market-cap index funds. Active and
    // leveraged wrappers around the same index keep only their
    // own tag; high-dividend index names that merely mention
    // MSCI臺灣 (00878) stay 高股息， not 市值型.
    if (
      !isActive &&
      !isLeveraged &&
      !tags.has("高股息") &&
      !isForeign &&
      MARKET_CAP_INDEX_RE.test(text)
    ) {
      tags.add("市值型");
    }
    // 主題 is keyword-based only — never a residual bucket, so a
    // newly listed fund with an unrevealing name stays 未歸類
    // until a human adds it to the override table above.
    if (
      THEME_SECTOR_RE.test(text) ||
      (!tags.has("高股息") && THEME_ESG_RE.test(text)) ||
      (!tags.has("高股息") &&
        !tags.has("美股型") &&
        !tags.has("市值型") &&
        THEME_FACTOR_RE.test(text))
    ) {
      tags.add("主題");
    }
  }

  return ETF_CATEGORIES.filter((c) => tags.has(c));
}

export type DividendCadence = {
  /** Ex-dividend events inside the trailing 12 months. */
  count12m: number;
  /** Cash dividend per unit summed over the trailing 12 months. */
  sum12m: number;
  /** 月配 / 雙月配 / 季配 / 半年配 / 年配 / 不定期 / 近12月無配息. */
  freqLabel: string;
  monthly: boolean;
  /** Most recent ex-dividend date (ISO), "" when none in window. */
  lastExDate: string;
};

/** Derive distribution cadence + trailing-12-month cash total
 *  from actual ex-dividend dates (TWSE TWT49U). Monthly means
 *  the median gap between consecutive ex-dates is ≤ 40 days
 *  over at least 3 events and the latest event is within
 *  50 days of the trade date (a fund that stopped paying
 *  monthly drops the tag instead of keeping it forever). */
export function dividendCadence(
  events: Array<{ date: string; cash: number }>,
  tradeDate: string,
): DividendCadence {
  const cutoff = new Date(`${tradeDate}T00:00:00`);
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  const cutoffIso = cutoff.toISOString().slice(0, 10);
  const inWindow = events
    .filter((e) => e.date > cutoffIso && e.date <= tradeDate)
    .sort((a, b) => a.date.localeCompare(b.date));
  const count12m = inWindow.length;
  const sum12m =
    Math.round(inWindow.reduce((s, e) => s + e.cash, 0) * 10000) / 10000;
  const last = inWindow[inWindow.length - 1];
  if (count12m === 0) {
    return {
      count12m,
      sum12m,
      freqLabel: "近12月無配息",
      monthly: false,
      lastExDate: "",
    };
  }
  if (count12m === 1) {
    return {
      count12m,
      sum12m,
      freqLabel: "年配",
      monthly: false,
      lastExDate: last?.date ?? "",
    };
  }
  const gaps: number[] = [];
  for (let i = 1; i < inWindow.length; i++) {
    const prev = inWindow[i - 1];
    const cur = inWindow[i];
    if (!prev || !cur) continue;
    gaps.push(
      Math.round(
        (new Date(`${cur.date}T00:00:00`).getTime() -
          new Date(`${prev.date}T00:00:00`).getTime()) /
          86400000,
      ),
    );
  }
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)] ?? 999;
  const daysSinceLast = last
    ? Math.round(
        (new Date(`${tradeDate}T00:00:00`).getTime() -
          new Date(`${last.date}T00:00:00`).getTime()) /
          86400000,
      )
    : 999;
  const monthly = count12m >= 3 && median <= 40 && daysSinceLast <= 50;
  const freqLabel = monthly
    ? "月配"
    : median <= 75
      ? "雙月配"
      : median <= 120
        ? "季配"
        : median <= 220
          ? "半年配"
          : "不定期";
  return {
    count12m,
    sum12m,
    freqLabel,
    monthly,
    lastExDate: last?.date ?? "",
  };
}
