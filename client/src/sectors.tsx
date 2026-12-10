import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
  UsLightTag,
  WeeklyForecastCell,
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

function leadLine(row: SectorRow): string {
  const parts: string[] = [];
  if (row.leader)
    parts.push(
      `領漲 ${row.leader.name}（${row.leader.code}）${fmtPct(row.leader.changePct)}`,
    );
  if (row.laggard)
    parts.push(
      `領跌 ${row.laggard.name}（${row.laggard.code}）${fmtPct(row.laggard.changePct)}`,
    );
  return parts.join("・");
}

function TwSectorsContent() {
  const query = useQuery({
    queryKey: ["sector-rotation"],
    queryFn: () => api.getSectorRotation({}),
    staleTime: 5 * 60 * 1000,
  });
  const [filter, setFilter] = useState<Category | "all">("all");
  const [flowPeriod, setFlowPeriod] = useState<FlowPeriod>("latest");
  const [flowParty, setFlowParty] = useState<FlowParty>("total");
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
        <span>
          漲跌慣例：<span className="up">紅漲</span>／<span className="down">綠跌</span>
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
          <section className="card" aria-label="輪動總覽">
            <h2>輪動總覽</h2>
            <p className="sub">
              {data.tradeDate} 收盤・加權指數近 1 日 {fmtPct(data.taiex.chg1d)}、近
              5 日 {fmtPct(data.taiex.chg5d)}、近 20 日 {fmtPct(data.taiex.chg20d)}
              ，各類股與大盤同期間比較
            </p>
            <div className="stat-grid">
              <div className="stat">
                <div className="v num up">{data.counts.strong}</div>
                <div className="l">強勢類股</div>
              </div>
              <div className="stat">
                <div className="v num">{data.counts.turningUp}</div>
                <div className="l">轉強類股</div>
              </div>
              <div className="stat">
                <div className="v num">{data.counts.turningDown}</div>
                <div className="l">轉弱類股</div>
              </div>
              <div className="stat">
                <div className="v num down">{data.counts.weak}</div>
                <div className="l">弱勢類股</div>
              </div>
            </div>
            {CAT_ORDER.map((cat) => {
              const members = data.sectors.filter((r) => r.category === cat);
              if (members.length === 0) return null;
              return (
                <div key={cat} style={{ marginTop: 8 }}>
                  <span className={CAT_TAG[cat]}>{CAT_LABEL[cat]}</span>{" "}
                  <span className="rot-chips" style={{ display: "inline-flex" }}>
                    {members.map((r) => (
                      <span key={r.name} className="rot-chip">
                        {r.name}
                        {r.rs20 != null && (
                          <>
                            {" "}
                            <b className={chgCls(r.rs20)}>
                              {r.rs20 > 0 ? "+" : r.rs20 < 0 ? "−" : ""}
                              {Math.abs(r.rs20).toFixed(1)}
                            </b>
                          </>
                        )}
                      </span>
                    ))}
                  </span>
                </div>
              );
            })}
            <div className="note-box">
              分類規則（相對強弱 RS＝類股漲跌幅 − 加權指數同期漲跌幅，單位為百分點；晶片數字為近
              20 日 RS）：<b>強勢</b>＝近 5 日與近 20 日 RS 都 ≥ 0；<b>轉強</b>＝近
              20 日 RS &lt; 0、近 5 日 RS ≥ 0（短線由弱轉強）；<b>轉弱</b>＝近 20
              日 RS ≥ 0、近 5 日 RS &lt; 0；<b>弱勢</b>＝兩者都 &lt; 0。
            </div>
          </section>

          <section className="card" aria-label="資金流向分布">
            <h2>資金流向分布</h2>
            <p className="sub">
              三大法人買賣超金額（新台幣億元）
              {data.flow.latestDate
                ? `・最新法人日 ${data.flow.latestDate}${flowPeriod === "d5" ? " 起近 5 個交易日累計" : ""}`
                : ""}
              ・外資、投信、自營商三方分開看；金額以買賣超股數 ×
              當日收盤價估算。板塊分布只計主要類股，複合指數（電子工業、機電、化學生技醫療、水泥窯製、塑膠化工）不重複計入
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
                      淨流入排行・{PARTY_LABEL[flowParty]}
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
                      淨流出排行・{PARTY_LABEL[flowParty]}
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
                <p className="sub" style={{ marginTop: 10 }}>
                  資料來源：證交所 T86 與櫃買中心三大法人買賣超日報（外資含外資自營商；自營商為自行買賣＋避險合計），
                  成分股依證交所／櫃買中心公司基本資料的產業別歸類（上市＋上櫃）。全市場合計涵蓋兩份報表的全部股票，
                  不受產業歸類影響；占比＝該板塊淨額 ÷ 全部主要類股同向淨額合計。各板塊的三方拆分列在每列下方，
                  與上方輪動總表的張數口徑（外資＋投信）不同，本節為三方金額口徑。本表為市場事實彙整，非投資建議。
                </p>
              </>
            )}
          </section>

          <section className="card" aria-label="類股輪動總表">
            <h2>類股輪動總表</h2>
            <p className="sub">
              37 個類股・依輪動分類與近 20 日相對強弱排序；量能變化＝最新交易日成分股成交股數合計
              vs 前 5 日平均；法人＝外資＋投信買賣超合計（張）
            </p>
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
            <table className="hold">
              <thead>
                <tr>
                  <th>類股</th>
                  <th className="r">近 1 日</th>
                  <th className="r">近 5 日</th>
                  <th className="r">近 20 日</th>
                  <th className="r hide-m">相對大盤 20 日</th>
                  <th className="r hide-m">量能變化</th>
                  <th className="r hide-m">法人最新日</th>
                  <th className="r">法人近 5 日</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.name}>
                    <td>
                      <span className="stk-name">{r.name}</span>{" "}
                      <span className={CAT_TAG[r.category]}>
                        {CAT_LABEL[r.category]}
                      </span>
                      <span className="lead-note">
                        指數 {r.close != null ? fmtPrice(r.close) : "—"}・成分股{" "}
                        {fmtInt(r.stockCount)} 檔
                      </span>
                      {leadLine(r) && (
                        <span className="lead-note">{leadLine(r)}</span>
                      )}
                    </td>
                    <td className={`r num ${chgCls(r.chg1d)}`}>
                      {arrow(r.chg1d)}
                      {fmtPct(r.chg1d)}
                    </td>
                    <td className={`r num ${chgCls(r.chg5d)}`}>
                      {fmtPct(r.chg5d)}
                    </td>
                    <td className={`r num ${chgCls(r.chg20d)}`}>
                      {fmtPct(r.chg20d)}
                    </td>
                    <td className={`r num hide-m ${chgCls(r.rs20)}`}>
                      {r.rs20 != null ? fmtPct(r.rs20) : "—"}
                    </td>
                    <td className={`r num hide-m ${chgCls(r.volumeChangePct)}`}>
                      {fmtPct(r.volumeChangePct)}
                    </td>
                    <td className={`r num hide-m ${chgCls(r.instLatestLots)}`}>
                      {r.instLatestLots != null
                        ? fmtSigned(r.instLatestLots)
                        : "—"}
                    </td>
                    <td className={`r num ${chgCls(r.inst5dLots)}`}>
                      {r.inst5dLots != null ? fmtSigned(r.inst5dLots) : "—"}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ color: "var(--dim)" }}>
                      此分類目前沒有類股。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <p className="sub" style={{ marginTop: 10 }}>
              資料來源：類股指數收盤與漲跌幅為證交所 MI_INDEX
              類股指數（逐日歷史）；成分股依證交所／櫃買中心公司基本資料的產業別歸類（上市＋上櫃）；
              法人買賣超為證交所 T86 與櫃買中心三大法人報表的外資＋投信合計，與排行頁連買／連賣同一口徑。
              複合指數成分：電子工業＝八個電子次產業合計、化學生技醫療＝化學＋生技醫療、水泥窯製＝水泥＋玻璃陶瓷、
              塑膠化工＝塑膠＋化學、機電＝電機機械＋電器電纜＋電子工業。領漲／領跌股取最新交易日漲跌幅最大／最小者，
              以成交值達新台幣 500 萬元的成分股為準（無符合者放寬至全部成分股）。上櫃的文化創意、農業科技無對應類股指數，不列入。
              本表為市場事實彙整，非投資建議。
            </p>
          </section>
        </>
      )}
    </div>
  );
}

/* ---------- 美股板塊（混合方案：11 檔 GICS 板塊 ETF＋13 檔對照） ---------- */

function UsSectorsContent() {
  const query = useQuery({
    queryKey: ["us-sectors"],
    queryFn: () => api.getUsSectors({}),
    staleTime: 5 * 60 * 1000,
  });
  const [filter, setFilter] = useState<Category | "all">("all");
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
        <span>
          漲跌慣例：<span className="up">紅漲</span>／<span className="down">綠跌</span>
        </span>
      </p>

      {query.isPending ? (
        <section className="card" aria-label="美股板塊輪動載入中">
          <h2>美股板塊輪動</h2>
          <p style={{ fontSize: 14 }}>
            板塊資料彙整中…（11 檔板塊 ETF 與 13 檔美股近一年日線，首次計算較久）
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
              {data.tradeDate} 收盤（美東）・S&P 500 近 1 日{" "}
              {fmtPct(data.benchmark.chg1d)}、近 5 日{" "}
              {fmtPct(data.benchmark.chg5d)}、近 20 日{" "}
              {fmtPct(data.benchmark.chg20d)}
              ，各板塊 ETF 與 S&P 500 同期間比較。板塊以 GICS 分類的 SPDR
              ETF 為代表（每檔背後為該產業數十至上百檔股票），11 檔 ETF
              僅供顯示，不進觀察名單、模擬交易與口訣。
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
            {CAT_ORDER.map((cat) => {
              const members = data.sectors.filter((r) => r.category === cat);
              if (members.length === 0) return null;
              return (
                <div key={cat} style={{ marginTop: 8 }}>
                  <span className={CAT_TAG[cat]}>{CAT_LABEL[cat]}</span>{" "}
                  <span className="rot-chips" style={{ display: "inline-flex" }}>
                    {members.map((r) => (
                      <span key={r.etf} className="rot-chip">
                        {r.name}（{r.etf}）
                        {r.rs20 != null && (
                          <>
                            {" "}
                            <b className={chgCls(r.rs20)}>
                              {r.rs20 > 0 ? "+" : r.rs20 < 0 ? "−" : ""}
                              {Math.abs(r.rs20).toFixed(1)}
                            </b>
                          </>
                        )}
                      </span>
                    ))}
                  </span>
                </div>
              );
            })}
            <div className="note-box">
              分類規則與台股板塊頁同一套（相對強弱 RS＝板塊漲跌幅 − S&P
              500 同期漲跌幅，單位為百分點；晶片數字為近 20 日 RS）：
              <b>強勢</b>＝近 5 日與近 20 日 RS 都 ≥ 0；<b>轉強</b>＝近 20
              日 RS &lt; 0、近 5 日 RS ≥ 0；<b>轉弱</b>＝近 20 日 RS ≥
              0、近 5 日 RS &lt; 0；<b>弱勢</b>＝兩者都 &lt; 0。
            </div>
          </section>

          <section className="card" aria-label="美股資金流向說明">
            <h2>資金流向分布</h2>
            <p style={{ fontSize: 14 }}>
              美股板塊不提供資金流向：本站沒有美股法人買賣超資料來源（美國市場不公布
              逐檔法人買賣超），無法像台股版那樣以三大法人金額估算各板塊的淨流入／流出，
              故本節不做、不以其他數據替代。台股版的資金流向分布請切換到「台股」查看。
            </p>
          </section>

          <section className="card" aria-label="美股板塊輪動總表">
            <h2>板塊輪動總表</h2>
            <p className="sub">
              11 個板塊・依輪動分類與近 20 日相對強弱排序；每個板塊下方列出觀察名單中
              屬於該板塊的美股（漲跌幅、訊號燈、方法6・下週預測）
            </p>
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
            <table className="hold">
              <thead>
                <tr>
                  <th>板塊（ETF）／你的股票</th>
                  <th className="r">近 1 日</th>
                  <th className="r hide-m">近 5 日</th>
                  <th className="r">近 20 日</th>
                  <th className="r hide-m">相對 S&P 500・20 日</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.etf}>
                    <td>
                      <span className="stk-name">{r.name}</span>{" "}
                      <span className="stk-code">{r.etf}</span>{" "}
                      <span className={CAT_TAG[r.category]}>
                        {CAT_LABEL[r.category]}
                      </span>
                      <span className="lead-note">
                        ETF {r.close != null ? fmtPrice(r.close) : "—"} 美元
                      </span>
                      {r.members.length === 0 ? (
                        <span className="lead-note">
                          觀察名單中沒有屬於此板塊的美股
                        </span>
                      ) : (
                        r.members.map((m) => (
                          <span
                            key={m.symbol}
                            className="lead-note"
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              gap: "2px 10px",
                              alignItems: "flex-start",
                              marginTop: 6,
                            }}
                          >
                            <span>
                              {m.name}（{m.symbol}）{" "}
                              <b className={chgCls(m.changePct)}>
                                {arrow(m.changePct)}
                                {fmtPct(m.changePct)}
                              </b>
                            </span>
                            <UsLightTag light={m.light} date={m.lightDate} />
                            <span style={{ minWidth: 120 }}>
                              <WeeklyForecastCell entry={m.weekly} />
                            </span>
                          </span>
                        ))
                      )}
                    </td>
                    <td className={`r num ${chgCls(r.chg1d)}`}>
                      {arrow(r.chg1d)}
                      {fmtPct(r.chg1d)}
                    </td>
                    <td className={`r num hide-m ${chgCls(r.chg5d)}`}>
                      {fmtPct(r.chg5d)}
                    </td>
                    <td className={`r num ${chgCls(r.chg20d)}`}>
                      {fmtPct(r.chg20d)}
                    </td>
                    <td className={`r num hide-m ${chgCls(r.rs20)}`}>
                      {r.rs20 != null ? fmtPct(r.rs20) : "—"}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ color: "var(--dim)" }}>
                      此分類目前沒有板塊。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <p className="sub" style={{ marginTop: 10 }}>
              資料來源：11 檔 GICS 板塊 SPDR ETF（XLK 科技、XLV 醫療、XLF
              金融、XLE 能源、XLB 原物料、XLI 工業、XLU 公用、XLP
              必需消費、XLY 非必需消費、XLRE 房地產、XLC 通訊服務）與
              S&P 500 的 Yahoo Finance 日線。13 檔美股的板塊歸屬：科技
              XLK＝NVDA、QCOM、AMD、AVGO、TSM、MSFT、AAPL、FTNT；通訊服務
              XLC＝GOOGL、META；非必需消費 XLY＝AMZN、TSLA；醫療
              XLV＝BIIB；其餘板塊目前沒有觀察名單股票。燈號與台股共用同一套燈號引擎，
              逐條條件見觀察名單頁。本表為市場事實彙整，非投資建議。
            </p>
          </section>
        </>
      )}
    </>
  );
}

export function SectorsPage() {
  const [market, setMarket] = useState<"tw" | "us">("tw");
  return (
    <div className="wrap">
      <div
        className="seg"
        role="group"
        aria-label="市場切換"
        style={{ margin: "0 0 10px" }}
      >
        <button
          type="button"
          className={market === "tw" ? "on" : ""}
          aria-pressed={market === "tw"}
          onClick={() => setMarket("tw")}
        >
          台股
        </button>
        <button
          type="button"
          className={market === "us" ? "on" : ""}
          aria-pressed={market === "us"}
          onClick={() => setMarket("us")}
        >
          美股
        </button>
      </div>
      {market === "tw" ? <TwSectorsContent /> : <UsSectorsContent />}
    </div>
  );
}
