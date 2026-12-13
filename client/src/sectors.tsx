import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
  arrow,
  chgCls,
  fmtInt,
  fmtPct,
  fmtPrice,
  fmtSigned,
} from "./shared";

type Rotation = ApiResponse<typeof api, "getSectorRotation">;
type SectorRow = Rotation["sectors"][number];
type Category = SectorRow["category"];

const CAT_LABEL: Record<Category, string> = {
  strong: "強勢",
  turningUp: "轉強",
  turningDown: "轉弱",
  weak: "弱勢",
  unknown: "待判定",
};
const CAT_TAG: Record<Category, string> = {
  strong: "tag bad",
  turningUp: "tag ok",
  turningDown: "tag mid",
  weak: "tag good",
  unknown: "tag",
};
type CountCat = "strong" | "turningUp" | "turningDown" | "weak";
const CAT_ORDER: CountCat[] = ["strong", "turningUp", "turningDown", "weak"];

/** A switch row with a small visible group label （市場／期間／法人別／
 *  分類）, mirroring the boards page's LabeledSeg so switch layers no
 *  longer look identical with only an aria-label to tell them apart. */
function SegRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
      <span className="seg-lab" aria-hidden="true">
        {label}
      </span>
      <div>{children}</div>
    </div>
  );
}

/* ---------- 資金流向分布 (three-party money flow) ---------- */
type FlowParty = "total" | "foreign" | "trust" | "dealer";
type FlowPeriod = "latest" | "d5";
const PARTY_LABEL: Record<FlowParty, string> = {
  total: "三方合計",
  foreign: "外資",
  trust: "投信",
  dealer: "自營商",
};
const PARTIES: FlowParty[] = ["total", "foreign", "trust", "dealer"];
const SPLIT_PARTIES: Array<"foreign" | "trust" | "dealer"> = [
  "foreign",
  "trust",
  "dealer",
];

function flowVal(
  r: SectorRow,
  party: FlowParty,
  period: FlowPeriod,
): number | null {
  if (period === "latest") {
    return party === "total"
      ? r.totalLatestYi
      : party === "foreign"
        ? r.foreignLatestYi
        : party === "trust"
          ? r.trustLatestYi
          : r.dealerLatestYi;
  }
  return party === "total"
    ? r.total5dYi
    : party === "foreign"
      ? r.foreign5dYi
      : party === "trust"
        ? r.trust5dYi
        : r.dealer5dYi;
}

/** Signed NT$ 億 with one decimal, e.g. +123.4 / −45.6. */
function fmtYi(v: number | null): string {
  if (v == null) return "—";
  const s = Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return (v > 0 ? "+" : v < 0 ? "−" : "") + s;
}

function FlowList({
  items,
  gross,
  dir,
  period,
}: {
  items: Array<{ r: SectorRow; v: number }>;
  gross: number;
  dir: "in" | "out";
  period: FlowPeriod;
}) {
  if (items.length === 0) {
    return (
      <p style={{ fontSize: 13.5, color: "var(--dim)" }}>
        {dir === "in" ? "此期間沒有淨流入的板塊。" : "此期間沒有淨流出的板塊。"}
      </p>
    );
  }
  return (
    <div>
      {items.map((x, i) => {
        const share = gross > 0 ? (Math.abs(x.v) / gross) * 100 : 0;
        return (
          <div className="flow-row" key={x.r.name}>
            <div className="flow-head">
              <span className={`rank-no ${dir === "in" ? "hot" : "cold"}`}>
                {i + 1}
              </span>
              <span className="stk-name">{x.r.name}</span>
              <span className="flow-amt">
                <span className={`num ${chgCls(x.v)}`} style={{ fontSize: 15 }}>
                  {fmtYi(x.v)}
                </span>
                <span className="flow-share">
                  占{dir === "in" ? "淨流入" : "淨流出"} {share.toFixed(1)}%
                </span>
              </span>
            </div>
            <div className="flow-bar">
              <i
                className={dir === "in" ? "" : "out"}
                style={{ width: `${Math.max(share, 1.5)}%` }}
              />
            </div>
            <div className="flow-split">
              {SPLIT_PARTIES.map((p) => {
                const sv = flowVal(x.r, p, period);
                return (
                  <span key={p} style={{ marginRight: 10 }}>
                    {PARTY_LABEL[p]}{" "}
                    <b className={chgCls(sv)}>{fmtYi(sv)}</b>
                  </span>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- 六段板塊卡（2026-12-13） ----------
 * 每個板塊一張卡，依序六段：定義、成分股、強弱、資金流向、
 * 領先落後股、風險提醒。台股定義依證交所產業分類（複合指數
 * 註明成分產業）；美股依 GICS 板塊（以 SPDR ETF 為代表）。
 * 數字全部沿用既有 getSectorRotation / getUsSectors 資料，
 * 每段標來源與日期；查不到的明說查不到。不寫買賣建議、
 * 買點、目標價，也不預測股價。 */
const TW_SECTOR_INFO: Record<string, { def: string; risk: string }> = {
  水泥: { def: "水泥、預拌混凝土等營建基礎建材的生產與銷售。", risk: "營建需求、能源與運輸成本、碳費與環保法規都會影響獲利。" },
  食品: { def: "食品加工、飲料、飼料、油脂等民生食品產業。", risk: "農產品與原物料價格、食品安全事件、匯率是主要變數。" },
  塑膠: { def: "塑膠原料、合成樹脂與塑化製品的製造。", risk: "油價與石化景氣循環、限塑等環保政策會影響需求與成本。" },
  紡織纖維: { def: "紡紗、織布、成衣與機能性布料等紡織供應鏈。", risk: "品牌客戶訂單與庫存、棉價與匯率波動是主要變數。" },
  電機機械: { def: "馬達、工具機、自動化設備與重電設備等機械產業。", risk: "企業資本支出景氣、訂單遞延、鋼價與匯率會影響表現。" },
  電器電纜: { def: "電線電纜、家電、照明等電器產品。", risk: "銅價、房市與公共工程進度、家電汰換需求是主要變數。" },
  玻璃陶瓷: { def: "玻璃、陶瓷、耐火材料等窯製產品。", risk: "營建與面板等下游需求、能源成本會影響獲利。" },
  造紙: { def: "紙漿、文化用紙、工業用紙與紙器包裝。", risk: "國際紙漿價格、環保法規與包裝需求是主要變數。" },
  鋼鐵: { def: "鋼品、鋼構、不鏽鋼等鋼鐵冶煉與加工。", risk: "國際鋼價、主要產鋼國產能、營建與製造業需求、碳邊境規範都會影響。" },
  橡膠: { def: "輪胎與橡膠製品的製造。", risk: "天然橡膠與油價、全球車市、匯率是主要變數。" },
  汽車: { def: "整車製造與汽車零組件供應鏈。", risk: "車市景氣、電動化轉型投入、關鍵零組件供應與匯率會影響表現。" },
  建材營造: { def: "營建工程、房地產開發與建材銷售。", risk: "房市政策與利率、土地與人工成本、推案與交屋進度是主要變數。" },
  航運: { def: "貨櫃航運、散裝航運與航空運輸。", risk: "運價波動、全球貿易量、油價與匯率對獲利影響大，景氣循環明顯。" },
  觀光餐旅: { def: "飯店、餐飲、旅行社與休閒娛樂產業。", risk: "觀光人潮、人力與食材成本、天候或疫病等事件會影響營運。" },
  金融保險: { def: "銀行、證券、保險與金融控股公司。", risk: "利率走勢、放款信用品質、投資部位受市場波動影響，以及資本與監理法規。" },
  貿易百貨: { def: "貿易、百貨零售與量販通路。", risk: "消費景氣、租金與人力成本、電商競爭是主要變數。" },
  其他: { def: "證交所產業分類中未歸入其他產業別的上市公司。", risk: "成分公司業務異質，板塊漲跌不易用單一產業因素解釋，個別公司事件影響較大。" },
  化學: { def: "化學原料、特用化學品、肥料與塗料等化工業。", risk: "原物料價格、環保與工安法規、下游需求是主要變數。" },
  生技醫療: { def: "製藥、醫療器材、醫療服務與生物科技。", risk: "研發與臨床進度、藥證審查結果、健保給付政策會影響營運。" },
  油電燃氣: { def: "石油煉製、天然氣供應與電力事業。", risk: "國際油氣價格、電價與氣價政策、碳排放法規是主要變數。" },
  半導體: { def: "IC 設計、晶圓代工、封裝測試與半導體設備材料。", risk: "半導體景氣循環、客戶庫存調整、資本支出、地緣政治與出口管制、匯率都會影響。" },
  電腦及週邊設備: { def: "個人電腦、伺服器、主機板與電腦周邊產品。", risk: "換機與伺服器需求、關鍵零組件價格、客戶集中度與匯率是主要變數。" },
  光電: { def: "面板、LED、光學鏡頭與太陽能等光電產業。", risk: "面板價格與供需、技術世代交替、匯率會影響獲利。" },
  通信網路: { def: "網通設備、電信服務與通訊模組。", risk: "客戶資本支出、通訊規格世代交替、訂單集中度是主要變數。" },
  電子零組件: { def: "被動元件、印刷電路板、連接器、電源等電子零組件。", risk: "下游庫存調整、原物料價格、客戶集中度會影響表現。" },
  電子通路: { def: "電子零組件的代理與經銷通路。", risk: "庫存水位、毛利率偏薄、匯率與客戶信用風險是主要變數。" },
  資訊服務: { def: "軟體、系統整合、雲端與資訊服務。", risk: "專案進度、人力成本、客戶資訊預算是主要變數。" },
  其他電子: { def: "未歸入電子次產業的電子公司，包含組裝代工等業務。", risk: "成分業務異質、客戶集中度與匯率影響較大。" },
  綠能環保: { def: "再生能源、廢棄物處理與環保工程。", risk: "政策費率與補貼、工程進度、環保法規變動是主要變數。" },
  數位雲端: { def: "雲端運算、資料中心與數位平台服務。", risk: "資本支出、電力成本、資訊安全與市場競爭會影響營運。" },
  運動休閒: { def: "運動用品、自行車與健身休閒產業。", risk: "品牌訂單與庫存、消費景氣、匯率是主要變數。" },
  居家生活: { def: "家具、家飾與生活用品的製造與零售。", risk: "房市與消費景氣、原物料價格、匯率會影響表現。" },
  電子工業: { def: "複合指數：半導體、電腦及週邊設備、光電、通信網路、電子零組件、電子通路、資訊服務、其他電子八個電子次產業合計。", risk: "與八個電子次產業重疊，不可與次產業數字相加；電子景氣循環、匯率與地緣因素影響大。" },
  化學生技醫療: { def: "複合指數：化學與生技醫療兩個產業合計。", risk: "與化學、生技醫療板塊重疊，不可相加；原物料價格與藥證、給付政策是主要變數。" },
  水泥窯製: { def: "複合指數：水泥與玻璃陶瓷兩個產業合計。", risk: "與水泥、玻璃陶瓷板塊重疊，不可相加；營建需求與能源成本是主要變數。" },
  塑膠化工: { def: "複合指數：塑膠與化學兩個產業合計。", risk: "與塑膠、化學板塊重疊，不可相加；油價與石化景氣循環影響大。" },
  機電: { def: "複合指數：電機機械、電器電纜與電子工業（八個電子次產業）合計。", risk: "與電機機械、電器電纜及各電子次產業重疊，不可相加；資本支出景氣與電子循環是主要變數。" },
};

const US_SECTOR_INFO: Record<string, { def: string; risk: string }> = {
  XLK: { def: "GICS 科技板塊：軟體、半導體、電腦硬體與資訊科技服務，以 XLK ETF 為代表。", risk: "估值對利率變化敏感，企業資本支出、出口管制與客戶集中度是主要變數。" },
  XLC: { def: "GICS 通訊服務板塊：電信、媒體與網路平台，以 XLC ETF 為代表。", risk: "廣告景氣、平台法規與競爭、訂閱成長變化會影響表現。" },
  XLY: { def: "GICS 非必需消費板塊：零售、電商、汽車、餐旅娛樂等非必需支出，以 XLY ETF 為代表。", risk: "消費景氣、利率、人力與物流成本是主要變數。" },
  XLV: { def: "GICS 醫療板塊：製藥、生物科技、醫療器材、醫療服務與保險，以 XLV ETF 為代表。", risk: "藥價政策、臨床與藥證結果、專利到期會影響營運。" },
  XLF: { def: "GICS 金融板塊：銀行、保險、資產管理與支付服務，以 XLF ETF 為代表。", risk: "利率曲線、信用損失、資本與監理法規是主要變數。" },
  XLE: { def: "GICS 能源板塊：石油與天然氣探勘、煉製與運輸，以 XLE ETF 為代表。", risk: "國際油氣價格、能源政策與資本支出紀律影響大。" },
  XLB: { def: "GICS 原物料板塊：化學、金屬礦業、建材與包裝，以 XLB ETF 為代表。", risk: "商品價格、全球製造業需求、環保法規是主要變數。" },
  XLI: { def: "GICS 工業板塊：航太國防、運輸、機械與商業服務，以 XLI ETF 為代表。", risk: "訂單能見度、供應鏈、政府預算是主要變數。" },
  XLU: { def: "GICS 公用板塊：電力、天然氣與水務公用事業，以 XLU ETF 為代表。", risk: "利率、電價審議、天災修復與資本支出會影響獲利。" },
  XLP: { def: "GICS 必需消費板塊：食品飲料、家用品、個人用品與零售通路，以 XLP ETF 為代表。", risk: "原物料成本、定價能力、匯率是主要變數。" },
  XLRE: { def: "GICS 房地產板塊：不動產投資信託（REITs）與房地產服務，以 XLRE ETF 為代表。", risk: "利率、出租率、融資成本與資產估值會影響表現。" },
};

function SectorSec({
  n,
  title,
  children,
}: {
  n: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="sector-sec">
      <h4>
        {n}・{title}
      </h4>
      {children}
    </div>
  );
}

function Pct({ v }: { v: number | null }) {
  return (
    <b className={`num ${chgCls(v)}`}>
      {arrow(v)}
      {fmtPct(v)}
    </b>
  );
}

/** 強弱段共用：板塊 1/5/20 日漲跌、相對基準 RS、分類判讀。 */
function StrengthBody({
  chg1d,
  chg5d,
  chg20d,
  rs5,
  rs20,
  category,
  benchmarkLabel,
  bench1d,
  bench5d,
  bench20d,
  extra,
}: {
  chg1d: number | null;
  chg5d: number | null;
  chg20d: number | null;
  rs5: number | null;
  rs20: number | null;
  category: Category;
  benchmarkLabel: string;
  bench1d: number | null;
  bench5d: number | null;
  bench20d: number | null;
  extra?: ReactNode;
}) {
  const catNote =
    category === "strong"
      ? "近 5 日與近 20 日相對強弱都 ≥ 0"
      : category === "turningUp"
        ? "近 20 日相對強弱 < 0、近 5 日已轉為 ≥ 0"
        : category === "turningDown"
          ? "近 20 日相對強弱 ≥ 0、近 5 日轉為 < 0"
          : category === "weak"
            ? "近 5 日與近 20 日相對強弱都 < 0"
            : "相對強弱資料不足，無法判定分類";
  return (
    <>
      <p>
        近 1 日 <Pct v={chg1d} />、近 5 日 <Pct v={chg5d} />、近 20 日{" "}
        <Pct v={chg20d} />；同期{benchmarkLabel}近 1 日 {fmtPct(bench1d)}
        、近 5 日 {fmtPct(bench5d)}、近 20 日 {fmtPct(bench20d)}。
      </p>
      <p>
        相對{benchmarkLabel}：近 5 日{" "}
        {rs5 != null ? `${rs5 > 0 ? "+" : ""}${rs5.toFixed(2)} 個百分點` : "查不到"}
        、近 20 日{" "}
        {rs20 != null ? `${rs20 > 0 ? "+" : ""}${rs20.toFixed(2)} 個百分點` : "查不到"}
        ，分類為「{CAT_LABEL[category]}」（{catNote}）。
        {extra}
      </p>
    </>
  );
}

function TwSectorCard({
  r,
  tradeDate,
  taiex,
  flowLatestDate,
  flowPeriod,
  flowParty,
}: {
  r: SectorRow;
  tradeDate: string;
  taiex: Rotation["taiex"];
  flowLatestDate: string;
  flowPeriod: FlowPeriod;
  flowParty: FlowParty;
}) {
  const info = TW_SECTOR_INFO[r.name];
  const flowV = flowVal(r, flowParty, flowPeriod);
  const flowDir =
    flowV == null
      ? null
      : flowV > 0
        ? "淨流入"
        : flowV < 0
          ? "淨流出"
          : "大致持平";
  return (
    <article className="card sector-card" aria-label={`${r.name}板塊`}>
      <div className="sector-card-head">
        <h3>{r.name}</h3>
        <span className={CAT_TAG[r.category]}>{CAT_LABEL[r.category]}</span>
        <span className="sector-card-meta">
          指數 {r.close != null ? fmtPrice(r.close) : "—"}・成分股{" "}
          {fmtInt(r.stockCount)} 檔・{tradeDate} 收盤
        </span>
      </div>

      <SectorSec n={1} title="定義">
        <p>{info?.def ?? "查不到此板塊的定義說明。"}</p>
        <p className="sector-src">
          產業別依證交所／櫃買中心公司基本資料的產業分類；類股指數為證交所
          MI_INDEX。
        </p>
      </SectorSec>

      <SectorSec n={2} title="成分股">
        {r.topConstituents.length > 0 ? (
          <>
            <p>
              主要成分股（{tradeDate} 成交值前 {r.topConstituents.length}{" "}
              檔，非市值權重）：
            </p>
            <ul className="sector-members">
              {r.topConstituents.map((c) => (
                <li key={c.code}>
                  {c.name}（{c.code}） <Pct v={c.changePct} />
                  <span className="sector-member-note">
                    成交值 {c.valueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億元
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>查不到成分股資料（產業別對照或最新交易日行情缺漏）。</p>
        )}
        <p className="sector-src">
          成分股歸類來源：證交所／櫃買中心產業別；漲跌幅與成交值為 {tradeDate}{" "}
          全市場逐日行情。共 {fmtInt(r.stockCount)} 檔。
        </p>
      </SectorSec>

      <SectorSec n={3} title="強弱">
        <StrengthBody
          chg1d={r.chg1d}
          chg5d={r.chg5d}
          chg20d={r.chg20d}
          rs5={r.rs5}
          rs20={r.rs20}
          category={r.category}
          benchmarkLabel="加權指數"
          bench1d={taiex.chg1d}
          bench5d={taiex.chg5d}
          bench20d={taiex.chg20d}
          extra={
            <>
              {" "}
              量能變化（最新交易日成分股成交股數 vs 前 5 日平均）
              {fmtPct(r.volumeChangePct)}。
            </>
          }
        />
        <p className="sector-src">
          來源：證交所 MI_INDEX 類股指數逐日收盤，基準日 {tradeDate}
          ；相對強弱＝板塊漲跌幅 − 加權指數同期漲跌幅。
        </p>
      </SectorSec>

      <SectorSec n={4} title="資金流向">
        {flowV == null ? (
          <p>
            查不到此板塊的法人資金流向（三大法人報表或收盤價缺漏）。
          </p>
        ) : (
          <p>
            {PARTY_LABEL[flowParty]}
            {flowPeriod === "d5" ? "近 5 個交易日累計" : "最新一天"}
            {flowDir}{" "}
            <b className={`num ${chgCls(flowV)}`}>{fmtYi(flowV)} 億元</b>
            ；拆分：外資 {fmtYi(flowVal(r, "foreign", flowPeriod))}、投信{" "}
            {fmtYi(flowVal(r, "trust", flowPeriod))}、自營商{" "}
            {fmtYi(flowVal(r, "dealer", flowPeriod))}（億元）。
          </p>
        )}
        <p>
          外資＋投信買賣超合計：最新日{" "}
          {r.instLatestLots != null ? `${fmtSigned(r.instLatestLots)} 張` : "查不到"}
          、近 5 日{" "}
          {r.inst5dLots != null ? `${fmtSigned(r.inst5dLots)} 張` : "查不到"}。
          {r.composite
            ? "此為複合指數，金額與成分產業重疊，「資金流向」組排行不重複計入。"
            : ""}
        </p>
        <p className="sector-src">
          與「資金流向」組同一份資料、同一組期間／法人別選擇（目前：
          {flowPeriod === "d5" ? "近 5 日" : "最新一天"}・{PARTY_LABEL[flowParty]}
          ，在上方或資金流向組切換）。來源：證交所 T86 與櫃買中心三大法人買賣超日報
          {flowLatestDate ? `，最新法人日 ${flowLatestDate}` : ""}
          ；金額以買賣超股數 × 當日收盤價估算。
        </p>
      </SectorSec>

      <SectorSec n={5} title="領先落後股">
        {r.leader || r.laggard ? (
          <p>
            {tradeDate} 成分股中，
            {r.leader ? (
              <>
                表現最好的是 {r.leader.name}（{r.leader.code}）{" "}
                <Pct v={r.leader.changePct} />
              </>
            ) : (
              "領先股查不到"
            )}
            ；
            {r.laggard ? (
              <>
                表現最差的是 {r.laggard.name}（{r.laggard.code}）{" "}
                <Pct v={r.laggard.changePct} />
              </>
            ) : (
              "落後股查不到"
            )}
            。
          </p>
        ) : (
          <p>查不到領先／落後股（最新交易日成分股行情缺漏）。</p>
        )}
        <p className="sector-src">
          以成交值達新台幣 500 萬元的成分股為準（無符合者放寬至全部成分股），依{" "}
          {tradeDate} 漲跌幅排序。
        </p>
      </SectorSec>

      <SectorSec n={6} title="風險提醒">
        <p>
          {info?.risk ?? "查不到此板塊的風險說明。"}
          {r.stockCount > 0 && r.stockCount <= 5
            ? `成分股僅 ${fmtInt(r.stockCount)} 檔，個別股票漲跌對板塊指數影響較大。`
            : ""}
        </p>
      </SectorSec>
    </article>
  );
}

function UsSectorCard({
  r,
  tradeDate,
  benchmark,
}: {
  r: UsSectorRow;
  tradeDate: string;
  benchmark: UsRotation["benchmark"];
}) {
  const info = US_SECTOR_INFO[r.etf];
  const ranked = r.members
    .filter((m) => m.changePct != null)
    .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0));
  const lead = ranked[0];
  const lag = ranked[ranked.length - 1];
  return (
    <article className="card sector-card" aria-label={`${r.name}板塊（${r.etf}）`}>
      <div className="sector-card-head">
        <h3>
          {r.name} <span className="stk-code">{r.etf}</span>
        </h3>
        <span className={CAT_TAG[r.category]}>{CAT_LABEL[r.category]}</span>
        <span className="sector-card-meta">
          ETF {r.close != null ? fmtPrice(r.close) : "—"} 美元・{tradeDate}{" "}
          收盤（美東）
        </span>
      </div>

      <SectorSec n={1} title="定義">
        <p>{info?.def ?? "查不到此板塊的定義說明。"}</p>
        <p className="sector-src">
          板塊以 GICS 分類的 SPDR 板塊 ETF 為代表，每檔背後為該產業數十至上百檔股票。
        </p>
      </SectorSec>

      <SectorSec n={2} title="成分股">
        {r.members.length > 0 ? (
          <>
            <p>觀察名單中屬於此板塊的美股：</p>
            <ul className="sector-members">
              {r.members.map((m) => (
                <li key={m.symbol}>
                  {m.name}（{m.symbol}） <Pct v={m.changePct} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>觀察名單中目前沒有屬於此板塊的美股。</p>
        )}
        <p className="sector-src">
          {r.etf} 的完整成分股名單本站查不到，只列觀察名單的歸屬（漲跌幅為{" "}
          {tradeDate} 美東收盤）。
        </p>
      </SectorSec>

      <SectorSec n={3} title="強弱">
        <StrengthBody
          chg1d={r.chg1d}
          chg5d={r.chg5d}
          chg20d={r.chg20d}
          rs5={r.rs5}
          rs20={r.rs20}
          category={r.category}
          benchmarkLabel="S&P 500"
          bench1d={benchmark.chg1d}
          bench5d={benchmark.chg5d}
          bench20d={benchmark.chg20d}
        />
        <p className="sector-src">
          來源：Yahoo Finance 日線（{r.etf} 與 S&P 500），基準日 {tradeDate}
          （美東）；相對強弱＝板塊 ETF 漲跌幅 − S&P 500 同期漲跌幅。
        </p>
      </SectorSec>

      <SectorSec n={4} title="資金流向">
        <p>
          查不到：美國市場不公布逐檔法人買賣超，本站沒有可用的資金流向資料來源，不以其他數據替代。台股版請切換到「資金流向」組查看。
        </p>
      </SectorSec>

      <SectorSec n={5} title="領先落後股">
        {lead && lag && ranked.length >= 2 ? (
          <p>
            觀察名單此板塊 {ranked.length} 檔中，{tradeDate}{" "}
            表現最好的是 {lead.name}（{lead.symbol}）{" "}
            <Pct v={lead.changePct} />；表現最差的是 {lag.name}（{lag.symbol}
            ） <Pct v={lag.changePct} />。
          </p>
        ) : lead ? (
          <p>
            觀察名單此板塊只有一檔：{lead.name}（{lead.symbol}）{" "}
            <Pct v={lead.changePct} />
            ，沒有第二檔可比較領先與落後；{r.etf}{" "}
            全成分股的領先／落後股本站查不到。
          </p>
        ) : (
          <p>
            查不到：觀察名單中沒有屬於此板塊的美股，{r.etf}{" "}
            全成分股的領先／落後股本站也查不到。
          </p>
        )}
        <p className="sector-src">依 {tradeDate}（美東）漲跌幅排序，範圍限觀察名單。</p>
      </SectorSec>

      <SectorSec n={6} title="風險提醒">
        <p>{info?.risk ?? "查不到此板塊的風險說明。"}</p>
      </SectorSec>
    </article>
  );
}

// 板塊頁 functional groups (2026-12-12): the page's blocks are split
// into three groups behind a sticky button bar (same pattern as the
// 今日 / 持股 / 觀察名單 pages) so the page no longer grows block
// after block. One group shows at a time (default: 台股板塊）; the
// collapsed 板塊說明 footer stays below the groups and never
// switches. Grouping is presentation only — every block keeps its
// content, numbers and data source, and each group's query only
// runs once that group is opened (same actions, same query keys /
// cache as before; 台股板塊 and 資金流向 share the one
// getSectorRotation payload, so switching between them never
// refetches).
//   台股板塊：台股輪動總覽、板塊卡片（37 個板塊，每卡六段）
//   資金流向：資金流向分布（三大法人淨流入／流出排行）
//   美股板塊：美股輪動總覽、板塊卡片（11 個板塊，每卡六段；成分股段列 13 檔個股對照（QQQ 為 ETF，不歸單一板塊））
const SECTOR_GROUPS = [
  { key: "tw", label: "台股板塊" },
  { key: "flow", label: "資金流向" },
  { key: "us", label: "美股板塊" },
] as const;
type SectorGroupKey = (typeof SECTOR_GROUPS)[number]["key"];

function TwSectorsContent({
  section,
  filter,
  setFilter,
  flowPeriod,
  setFlowPeriod,
  flowParty,
  setFlowParty,
} : {
  /** Which functional group is showing: 台股板塊 (overview + table)
   *  or 資金流向 (money-flow distribution). Both read the same
   *  getSectorRotation query/cache. */
  section: "sectors" | "flow";
  filter: Category | "all";
  setFilter: (v: Category | "all") => void;
  flowPeriod: FlowPeriod;
  setFlowPeriod: (v: FlowPeriod) => void;
  flowParty: FlowParty;
  setFlowParty: (v: FlowParty) => void;
}) {
  const query = useQuery({
    queryKey: ["sector-rotation"],
    queryFn: () => api.getSectorRotation({}),
    staleTime: 5 * 60 * 1000,
  });
  const data = query.data;
  const rows = useMemo(() => {
    const all = data?.sectors ?? [];
    return filter === "all" ? all : all.filter((r) => r.category === filter);
  }, [data, filter]);
  // Money-flow distribution: primary sectors only (composite indices
  // would double count), scored by the selected party + period.
  const flowScored = useMemo(() => {
    const all = (data?.sectors ?? []).filter((r) => !r.composite);
    return all
      .map((r) => ({ r, v: flowVal(r, flowParty, flowPeriod) }))
      .filter((x): x is { r: SectorRow; v: number } => x.v != null);
  }, [data, flowParty, flowPeriod]);
  const flowGrossIn = flowScored.reduce((s, x) => (x.v > 0 ? s + x.v : s), 0);
  const flowGrossOut = flowScored.reduce((s, x) => (x.v < 0 ? s - x.v : s), 0);
  const flowInflow = [...flowScored]
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 10);
  const flowOutflow = [...flowScored]
    .filter((x) => x.v < 0)
    .sort((a, b) => a.v - b.v)
    .slice(0, 10);
  const flowReady =
    data?.flow != null &&
    (data.flow.totalYi != null || data.flow.total5dYi != null);
  const fl = data?.flow;
  const flowTiles = [
    {
      label: "外資",
      v: fl ? (flowPeriod === "latest" ? fl.foreignYi : fl.foreign5dYi) : null,
    },
    {
      label: "投信",
      v: fl ? (flowPeriod === "latest" ? fl.trustYi : fl.trust5dYi) : null,
    },
    {
      label: "自營商",
      v: fl ? (flowPeriod === "latest" ? fl.dealerYi : fl.dealer5dYi) : null,
    },
    {
      label: "三方合計",
      v: fl ? (flowPeriod === "latest" ? fl.totalYi : fl.total5dYi) : null,
    },
  ];

  return (
    <div>
      <p className="dateline">
        <span>
          <b>{data?.tradeDate ? `${data.tradeDate} 收盤` : "資料待更新"}</b>
          板塊輪動・證交所 37 個類股指數
        </span>
        <span>
          {data?.ok
            ? `以最近 ${data.sessionsUsed} 個交易日計算・法人資料近 ${data.instDaysUsed} 日`
            : "開啟時即時彙整類股指數、全市場逐日行情與法人買賣超"}
        </span>
      </p>

      {query.isPending ? (
        <section className="card" aria-label="板塊輪動載入中">
          <h2>板塊輪動</h2>
          <p style={{ fontSize: 14 }}>
            板塊資料彙整中…（類股指數近 66 日序列、全市場成分股量能與法人買賣超，首次計算較久）
          </p>
        </section>
      ) : !data || !data.ok ? (
        <section className="card" aria-label="板塊輪動">
          <h2>板塊輪動</h2>
          <p style={{ fontSize: 14 }}>
            {data?.message ?? "板塊資料暫時無法取得，請稍後重新整理。"}
          </p>
        </section>
      ) : (
        <>
          {section === "sectors" && (
          <section className="card" aria-label="輪動總覽">
            <h2>輪動總覽</h2>
            <p className="sub">
              加權指數近 1 日 {fmtPct(data.taiex.chg1d)}、近 5 日{" "}
              {fmtPct(data.taiex.chg5d)}、近 20 日 {fmtPct(data.taiex.chg20d)}
              ，各板塊與大盤同期間比較
            </p>
            <div className="stat-grid">
              <div className="stat">
                <div className="v num up">{data.counts.strong}</div>
                <div className="l">強勢板塊</div>
              </div>
              <div className="stat">
                <div className="v num">{data.counts.turningUp}</div>
                <div className="l">轉強板塊</div>
              </div>
              <div className="stat">
                <div className="v num">{data.counts.turningDown}</div>
                <div className="l">轉弱板塊</div>
              </div>
              <div className="stat">
                <div className="v num down">{data.counts.weak}</div>
                <div className="l">弱勢板塊</div>
              </div>
            </div>
            <p className="sub" style={{ marginTop: 8 }}>
              分類依相對強弱（RS）判定，各板塊的分類與 RS20 見下方板塊卡片；規則見頁尾「板塊說明」。
            </p>
          </section>
          )}

          {section === "flow" && (
          <section className="card" aria-label="資金流向分布">
            <h2>資金流向分布</h2>
            <p className="sub">
              三大法人買賣超金額（新台幣億元）
              {data.flow.latestDate
                ? `・最新法人日 ${data.flow.latestDate}${flowPeriod === "d5" ? " 起近 5 個交易日累計" : ""}`
                : ""}
              ・金額以買賣超股數 × 當日收盤價估算；口徑與來源見頁尾「板塊說明」
            </p>
            {!flowReady ? (
              <p style={{ fontSize: 14 }}>
                法人資金流向資料待更新（三大法人報表或收盤價暫時無法取得），稍後重新整理即可再試。
              </p>
            ) : (
              <>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "2px 18px",
                    alignItems: "flex-start",
                  }}
                >
                  <SegRow label="期間">
                    <div className="seg" role="group" aria-label="資金流向期間">
                      <button
                        type="button"
                        className={flowPeriod === "latest" ? "on" : ""}
                        onClick={() => setFlowPeriod("latest")}
                      >
                        最新一天
                      </button>
                      <button
                        type="button"
                        className={flowPeriod === "d5" ? "on" : ""}
                        onClick={() => setFlowPeriod("d5")}
                      >
                        近 5 日
                      </button>
                    </div>
                  </SegRow>
                  <SegRow label="法人別">
                    <div className="seg segwrap" role="group" aria-label="資金流向法人別">
                      {PARTIES.map((p) => (
                        <button
                          key={p}
                          type="button"
                          className={flowParty === p ? "on" : ""}
                          onClick={() => setFlowParty(p)}
                        >
                          {PARTY_LABEL[p]}
                        </button>
                      ))}
                    </div>
                  </SegRow>
                </div>
                <div className="stat-grid" style={{ marginTop: 2 }}>
                  {flowTiles.map((t) => (
                    <div className="stat" key={t.label}>
                      <div className={`v num ${chgCls(t.v)}`}>{fmtYi(t.v)}</div>
                      <div className="l">{t.label}・全市場（億元）</div>
                    </div>
                  ))}
                </div>
                <div className="flow-cols">
                  <div>
                    <h3>
                      淨流入排行（前 10 名）・{PARTY_LABEL[flowParty]}
                      {flowPeriod === "d5" ? "（近 5 日）" : ""}
                    </h3>
                    <FlowList
                      items={flowInflow}
                      gross={flowGrossIn}
                      dir="in"
                      period={flowPeriod}
                    />
                  </div>
                  <div>
                    <h3>
                      淨流出排行（前 10 名）・{PARTY_LABEL[flowParty]}
                      {flowPeriod === "d5" ? "（近 5 日）" : ""}
                    </h3>
                    <FlowList
                      items={flowOutflow}
                      gross={flowGrossOut}
                      dir="out"
                      period={flowPeriod}
                    />
                  </div>
                </div>
              </>
            )}
          </section>
          )}

          {section === "sectors" && (
          <>
            <section className="card" aria-label="板塊卡片篩選">
              <h2>板塊卡片</h2>
              <p className="sub">
                共 37 個板塊，每個板塊一張卡，依序六段：定義、成分股、強弱、資金流向、領先落後股、風險提醒。排序：先依輪動分類（強勢→轉強→轉弱→弱勢），同分類依近
                20 日相對強弱（RS20）由高至低。資金流向段與「資金流向」組連動，下方期間／法人別與該組共用同一組選擇。
              </p>
              <SegRow label="分類">
                <div className="seg segwrap" role="group" aria-label="輪動分類篩選">
                  <button
                    type="button"
                    className={filter === "all" ? "on" : ""}
                    onClick={() => setFilter("all")}
                  >
                    全部 {data.sectors.length}
                  </button>
                  {CAT_ORDER.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={filter === cat ? "on" : ""}
                      onClick={() => setFilter(cat)}
                    >
                      {CAT_LABEL[cat]} {data.counts[cat]}
                    </button>
                  ))}
                </div>
              </SegRow>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "2px 18px",
                  alignItems: "flex-start",
                  marginTop: 6,
                }}
              >
                <SegRow label="期間">
                  <div className="seg" role="group" aria-label="板塊卡資金流向期間">
                    <button
                      type="button"
                      className={flowPeriod === "latest" ? "on" : ""}
                      onClick={() => setFlowPeriod("latest")}
                    >
                      最新一天
                    </button>
                    <button
                      type="button"
                      className={flowPeriod === "d5" ? "on" : ""}
                      onClick={() => setFlowPeriod("d5")}
                    >
                      近 5 日
                    </button>
                  </div>
                </SegRow>
                <SegRow label="法人別">
                  <div className="seg segwrap" role="group" aria-label="板塊卡資金流向法人別">
                    {PARTIES.map((p) => (
                      <button
                        key={p}
                        type="button"
                        className={flowParty === p ? "on" : ""}
                        onClick={() => setFlowParty(p)}
                      >
                        {PARTY_LABEL[p]}
                      </button>
                    ))}
                  </div>
                </SegRow>
              </div>
            </section>
            {rows.length === 0 ? (
              <section className="card" aria-label="板塊卡片">
                <p style={{ fontSize: 14, color: "var(--dim)" }}>
                  此分類目前沒有板塊。
                </p>
              </section>
            ) : (
              <div className="sector-cards">
                {rows.map((r) => (
                  <TwSectorCard
                    key={r.name}
                    r={r}
                    tradeDate={data.tradeDate}
                    taiex={data.taiex}
                    flowLatestDate={data.flow.latestDate}
                    flowPeriod={flowPeriod}
                    flowParty={flowParty}
                  />
                ))}
              </div>
            )}
          </>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- 美股板塊（混合方案：11 檔 GICS 板塊 ETF＋13 檔個股對照） ---------- */

type UsRotation = ApiResponse<typeof api, "getUsSectors">;
type UsSectorRow = UsRotation["sectors"][number];

function UsSectorsContent({
  filter,
  setFilter,
} : {
  filter: Category | "all";
  setFilter: (v: Category | "all") => void;
}) {
  const query = useQuery({
    queryKey: ["us-sectors"],
    queryFn: () => api.getUsSectors({}),
    staleTime: 5 * 60 * 1000,
  });
  const data = query.data;
  const rows = useMemo(() => {
    const all = data?.sectors ?? [];
    return filter === "all" ? all : all.filter((r) => r.category === filter);
  }, [data, filter]);

  return (
    <>
      <p className="dateline">
        <span>
          <b>{data?.tradeDate ? `${data.tradeDate} 收盤（美東）` : "資料待更新"}</b>
          美股板塊輪動・11 檔 GICS 板塊 ETF
        </span>
        <span>
          {data?.ok
            ? "Yahoo Finance 日線・相對強弱基準為 S&P 500"
            : "開啟時即時彙整板塊 ETF 與 S&P 500 日線"}
        </span>
      </p>

      {query.isPending ? (
        <section className="card" aria-label="美股板塊輪動載入中">
          <h2>美股板塊輪動</h2>
          <p style={{ fontSize: 14 }}>
            板塊資料彙整中…（11 檔板塊 ETF 與 14 檔美股近一年日線，首次計算較久）
          </p>
        </section>
      ) : !data || !data.ok ? (
        <section className="card" aria-label="美股板塊輪動">
          <h2>美股板塊輪動</h2>
          <p style={{ fontSize: 14 }}>
            {data?.message ?? "美股板塊資料暫時無法取得，請稍後重新整理。"}
          </p>
        </section>
      ) : (
        <>
          <section className="card" aria-label="美股輪動總覽">
            <h2>輪動總覽</h2>
            <p className="sub">
              S&P 500 近 1 日 {fmtPct(data.benchmark.chg1d)}、近 5 日{" "}
              {fmtPct(data.benchmark.chg5d)}、近 20 日{" "}
              {fmtPct(data.benchmark.chg20d)}
              ，各板塊 ETF 與 S&P 500 同期間比較
            </p>
            <div className="stat-grid">
              <div className="stat">
                <div className="v num up">{data.counts.strong}</div>
                <div className="l">強勢板塊</div>
              </div>
              <div className="stat">
                <div className="v num">{data.counts.turningUp}</div>
                <div className="l">轉強板塊</div>
              </div>
              <div className="stat">
                <div className="v num">{data.counts.turningDown}</div>
                <div className="l">轉弱板塊</div>
              </div>
              <div className="stat">
                <div className="v num down">{data.counts.weak}</div>
                <div className="l">弱勢板塊</div>
              </div>
            </div>
            <p className="sub" style={{ marginTop: 8 }}>
              分類依相對強弱（RS）判定，各板塊的分類與 RS20 見下方板塊卡片；規則見頁尾「板塊說明」。
            </p>
          </section>

          <p className="sub" style={{ margin: "2px 2px 12px" }}>
            美股板塊不提供資金流向：美國市場不公布逐檔法人買賣超，本站沒有可用的資料來源；台股版請切換到「資金流向」查看。
          </p>

          <section className="card" aria-label="美股板塊卡片篩選">
            <h2>板塊卡片</h2>
            <p className="sub">
              共 11 個板塊，每個板塊一張卡，依序六段：定義、成分股、強弱、資金流向、領先落後股、風險提醒。排序：先依輪動分類（強勢→轉強→轉弱→弱勢），同分類依近
              20 日相對強弱（RS20）由高至低。成分股段列觀察名單中屬於該板塊的美股與其漲跌幅。
            </p>
            <SegRow label="分類">
              <div className="seg segwrap" role="group" aria-label="輪動分類篩選">
                <button
                  type="button"
                  className={filter === "all" ? "on" : ""}
                  onClick={() => setFilter("all")}
                >
                  全部 {data.sectors.length}
                </button>
                {CAT_ORDER.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={filter === cat ? "on" : ""}
                    onClick={() => setFilter(cat)}
                  >
                    {CAT_LABEL[cat]} {data.counts[cat]}
                  </button>
                ))}
              </div>
            </SegRow>
          </section>
          {rows.length === 0 ? (
            <section className="card" aria-label="美股板塊卡片">
              <p style={{ fontSize: 14, color: "var(--dim)" }}>
                此分類目前沒有板塊。
              </p>
            </section>
          ) : (
            <div className="sector-cards">
              {rows.map((r) => (
                <UsSectorCard
                  key={r.etf}
                  r={r}
                  tradeDate={data.tradeDate}
                  benchmark={data.benchmark}
                />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

/** Page-footer guide, collapsed by default (same pattern as the
 *  boards page's BoardGuide): the classification rules, composite
 *  index definitions, money-flow caliber and data sources for BOTH
 *  markets live here exactly once, and the page's single disclaimer
 *  sits at its end. Each section above keeps only a one-line pointer. */
function SectorGuide() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card" aria-label="板塊說明" style={{ marginTop: 14 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <h2 style={{ margin: 0 }}>板塊說明</h2>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "收合說明 ▴" : "展開說明 ▾"}
        </button>
      </div>
      <p className="sub">
        六段寫法、分類規則、複合指數定義、資金流向口徑與資料來源集中在這一節；漲跌慣例為
        <span className="up">紅漲</span>／<span className="down">綠跌</span>。
      </p>
      {open && (
        <>
          <h3>六段寫法（台股、美股同一套）</h3>
          <p style={{ fontSize: 14 }}>
            每個板塊一張卡，依序六段：<b>定義</b>（板塊是什麼、包含哪些業務；台股依證交所產業分類，美股依
            GICS 板塊）、<b>成分股</b>（台股為最新交易日成交值前 8
            檔的主要成分股，非市值權重；美股為觀察名單中屬於該板塊的股票，ETF
            完整成分股名單本站查不到）、<b>強弱</b>（板塊漲跌與相對基準的相對強弱）、
            <b>資金流向</b>（台股用三大法人買賣超金額，與「資金流向」組同一份資料、同一組期間／法人別選擇，兩邊切換連動；美股查不到，卡片內明說）、
            <b>領先落後股</b>（成分股中表現最好與最差者）、<b>風險提醒</b>（該板塊要注意的事）。每段標來源與日期，查不到的明說查不到；本頁不寫買賣建議、買點、目標價，也不預測股價。
          </p>
          <h3 style={{ marginTop: 16 }}>分類規則（台股、美股同一套）</h3>
          <p style={{ fontSize: 14 }}>
            相對強弱 RS＝板塊漲跌幅 − 基準指數同期漲跌幅，單位為百分點（台股基準為加權指數、美股基準為
            S&P 500）：<b>強勢</b>＝近 5 日與近 20 日 RS 都 ≥ 0；<b>轉強</b>＝近
            20 日 RS &lt; 0、近 5 日 RS ≥ 0（短線由弱轉強）；<b>轉弱</b>＝近 20
            日 RS ≥ 0、近 5 日 RS &lt; 0；<b>弱勢</b>＝兩者都 &lt;
            0。板塊卡片先依分類（強勢→轉強→轉弱→弱勢）、同分類再依近 20 日 RS
            由高至低排序。
          </p>
          <h3 style={{ marginTop: 16 }}>台股口徑與來源</h3>
          <p style={{ fontSize: 14 }}>
            類股指數收盤與漲跌幅為證交所 MI_INDEX
            類股指數（逐日歷史）；成分股依證交所／櫃買中心公司基本資料的產業別歸類（上市＋上櫃）。
            複合指數成分：電子工業＝八個電子次產業合計、化學生技醫療＝化學＋生技醫療、水泥窯製＝水泥＋玻璃陶瓷、
            塑膠化工＝塑膠＋化學、機電＝電機機械＋電器電纜＋電子工業；資金流向分布只計主要板塊，複合指數不重複計入。
            上櫃的文化創意、農業科技無對應類股指數，不列入。領漲／領跌股取最新交易日漲跌幅最大／最小者，
            以成交值達新台幣 500 萬元的成分股為準（無符合者放寬至全部成分股）。
            資金流向分布：法人買賣超為證交所 T86
            與櫃買中心三大法人買賣超日報（外資含外資自營商；自營商為自行買賣＋避險合計），
            金額以買賣超股數 × 當日收盤價估算；全市場合計涵蓋兩份報表的全部股票，不受產業歸類影響；
            占比＝該板塊淨額 ÷ 全部主要板塊同向淨額合計，各板塊的三方拆分列在每列下方。
            板塊卡資金流向段的外資＋投信買賣超合計（張），與排行頁連買／連賣同一口徑，與資金流向分布的三方金額口徑不同。
          </p>
          <h3 style={{ marginTop: 16 }}>美股口徑與來源</h3>
          <p style={{ fontSize: 14 }}>
            11 檔 GICS 板塊 SPDR ETF（XLK 科技、XLV 醫療、XLF 金融、XLE
            能源、XLB 原物料、XLI 工業、XLU 公用、XLP 必需消費、XLY
            非必需消費、XLRE 房地產、XLC 通訊服務）與 S&P 500 的 Yahoo
            Finance
            日線；板塊以該 ETF 為代表（每檔背後為該產業數十至上百檔股票），11
            檔 ETF 僅供顯示，不進觀察名單、模擬交易與口訣。14
            檔美股觀察名單中，13 檔個股的板塊歸屬：科技 XLK＝NVDA、QCOM、AMD、AVGO、TSM、MSFT、AAPL、FTNT；通訊服務
            XLC＝GOOGL、META；非必需消費 XLY＝AMZN、TSLA；醫療
            XLV＝BIIB。QQQ 是 Nasdaq-100 ETF，橫跨多個板塊，不歸入單一板塊。
            美股不提供資金流向：美國市場不公布逐檔法人買賣超，本站沒有可用的資料來源，不以其他數據替代。
          </p>
          <p className="sub" style={{ marginTop: 12 }}>
            本頁為市場事實彙整，非投資建議。
          </p>
        </>
      )}
    </section>
  );
}

export function SectorsPage() {
  // Selected functional group (see SECTOR_GROUPS). Starts on 台股板塊
  // every time the page opens; switching only changes which blocks
  // render — data comes from the same actions/cache, fetched when
  // the group is first opened.
  const [group, setGroup] = useState<SectorGroupKey>("tw");
  const groupBarRef = useRef<HTMLElement | null>(null);
  const selectGroup = (key: SectorGroupKey) => {
    setGroup(key);
    // If the button bar is already stuck to the top (the user
    // scrolled deep into the previous group), align the new
    // group's top under the bar instead of leaving the viewport
    // stranded mid-page; near the top, leave the scroll untouched.
    const bar = groupBarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (window.scrollY > target) window.scrollTo({ top: target });
  };
  // Per-block switch state lives here so switching groups (which
  // unmounts the previous group's blocks) does not reset the
  // reader's 篩選 / 期間 / 法人別 choices.
  const [twFilter, setTwFilter] = useState<Category | "all">("all");
  const [flowPeriod, setFlowPeriod] = useState<FlowPeriod>("latest");
  const [flowParty, setFlowParty] = useState<FlowParty>("total");
  const [usFilter, setUsFilter] = useState<Category | "all">("all");
  return (
    <div className="wrap">
      {/* Functional group switcher: sticky under the top bar so it
          stays reachable while scrolling; horizontally scrollable
          on phones. The 板塊說明 footer below never switches. */}
      <nav
        className="sectors-groupbar"
        aria-label="板塊頁分類"
        ref={groupBarRef}
      >
        {SECTOR_GROUPS.map((g) => (
          <button
            key={g.key}
            type="button"
            className={group === g.key ? "on" : ""}
            aria-pressed={group === g.key}
            onClick={() => selectGroup(g.key)}
          >
            {g.label}
          </button>
        ))}
      </nav>
      {group === "us" ? (
        <UsSectorsContent filter={usFilter} setFilter={setUsFilter} />
      ) : (
        <TwSectorsContent
          section={group === "flow" ? "flow" : "sectors"}
          filter={twFilter}
          setFilter={setTwFilter}
          flowPeriod={flowPeriod}
          setFlowPeriod={setFlowPeriod}
          flowParty={flowParty}
          setFlowParty={setFlowParty}
        />
      )}
      <SectorGuide />
    </div>
  );
}
