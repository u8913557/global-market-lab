import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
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
//   台股板塊：台股輪動總覽、板塊輪動總表（37 個板塊）
//   資金流向：資金流向分布（三大法人淨流入／流出排行）
//   美股板塊：美股輪動總覽、板塊輪動總表（11 個板塊＋13 檔對照）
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
              分類依相對強弱（RS）判定，各板塊的分類與 RS20 見下方總表；規則見頁尾「板塊說明」。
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
          <section className="card" aria-label="板塊輪動總表">
            <h2>板塊輪動總表</h2>
            <p className="sub">
              共 37 個板塊；排序：先依輪動分類（強勢→轉強→轉弱→弱勢），同分類依近
              20 日相對強弱（RS20）由高至低。量能變化＝最新交易日成分股成交股數合計
              vs 前 5 日平均；法人＝外資＋投信買賣超合計（張）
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
            <table className="hold">
              <thead>
                <tr>
                  <th>板塊</th>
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
                      <span className="lead-note" style={{ fontSize: 11.5 }}>
                        指數 {r.close != null ? fmtPrice(r.close) : "—"}・成分股{" "}
                        {fmtInt(r.stockCount)} 檔
                        {leadLine(r) ? `・${leadLine(r)}` : ""}
                      </span>
                      <span className="lead-note only-m">
                        相對大盤 20 日 {r.rs20 != null ? fmtPct(r.rs20) : "—"}
                        ・量能 {fmtPct(r.volumeChangePct)}・法人最新日{" "}
                        {r.instLatestLots != null
                          ? `${fmtSigned(r.instLatestLots)} 張`
                          : "—"}
                      </span>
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
                      此分類目前沒有板塊。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <p className="sub" style={{ marginTop: 10 }}>
              資料來源與口徑（成分股歸類、複合指數成分、領漲／領跌定義）見頁尾「板塊說明」。
            </p>
          </section>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- 美股板塊（混合方案：11 檔 GICS 板塊 ETF＋13 檔對照） ---------- */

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
              分類依相對強弱（RS）判定，各板塊的分類與 RS20 見下方總表；規則見頁尾「板塊說明」。
            </p>
          </section>

          <p className="sub" style={{ margin: "2px 2px 12px" }}>
            美股板塊不提供資金流向：美國市場不公布逐檔法人買賣超，本站沒有可用的資料來源；台股版請切換到「資金流向」查看。
          </p>

          <section className="card" aria-label="美股板塊輪動總表">
            <h2>板塊輪動總表</h2>
            <p className="sub">
              共 11 個板塊；排序：先依輪動分類（強勢→轉強→轉弱→弱勢），同分類依近
              20 日相對強弱（RS20）由高至低。每個板塊下方列出觀察名單中
              屬於該板塊的美股（漲跌幅、訊號燈、方法6・下週預測）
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
            <table className="hold">
              <thead>
                <tr>
                  <th>板塊（ETF）</th>
                  <th className="r">近 1 日</th>
                  <th className="r hide-m">近 5 日</th>
                  <th className="r">近 20 日</th>
                  <th className="r hide-m">相對 S&P 500・20 日</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.etf}>
                    <tr>
                      <td>
                        <span className="stk-name">{r.name}</span>{" "}
                        <span className="stk-code">{r.etf}</span>{" "}
                        <span className={CAT_TAG[r.category]}>
                          {CAT_LABEL[r.category]}
                        </span>
                        <span className="lead-note">
                          ETF {r.close != null ? fmtPrice(r.close) : "—"} 美元
                        </span>
                        <span className="lead-note only-m">
                          近 5 日 {fmtPct(r.chg5d)}・相對 S&P 500（20 日）
                          {r.rs20 != null ? ` ${fmtPct(r.rs20)}` : " —"}
                        </span>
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
                    {r.members.length > 0 && (
                      <tr>
                        <td
                          colSpan={5}
                          style={{
                            paddingTop: 2,
                            paddingBottom: 8,
                            paddingLeft: 14,
                          }}
                        >
                          {r.members.map((m, mi) => (
                            <div
                              key={m.symbol}
                              style={{
                                display: "flex",
                                flexWrap: "wrap",
                                alignItems: "center",
                                gap: "2px 12px",
                                padding: "4px 0",
                                borderTop:
                                  mi > 0
                                    ? "1px dashed var(--line-soft)"
                                    : undefined,
                              }}
                            >
                              <span style={{ fontSize: 13 }}>
                                {m.name}（{m.symbol}）{" "}
                                <b
                                  className={chgCls(m.changePct)}
                                  style={{ whiteSpace: "nowrap" }}
                                >
                                  {arrow(m.changePct)}
                                  {fmtPct(m.changePct)}
                                </b>
                              </span>
                              <UsLightTag light={m.light} date={m.lightDate} />
                              <WeeklyForecastCell entry={m.weekly} small />
                            </div>
                          ))}
                        </td>
                      </tr>
                    )}
                  </Fragment>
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
            {data.sectors.some((s) => s.members.length === 0) && (
              <p className="sub" style={{ marginTop: 10 }}>
                觀察名單中目前沒有股票的板塊：
                {data.sectors
                  .filter((s) => s.members.length === 0)
                  .map((s) => `${s.name}（${s.etf}）`)
                  .join("、")}
                。
              </p>
            )}
            <p className="sub" style={{ marginTop: 10 }}>
              11 檔板塊 ETF 清單、13 檔美股的板塊歸屬與資料來源見頁尾「板塊說明」。
            </p>
          </section>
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
        分類規則、複合指數定義、資金流向口徑與資料來源集中在這一節；漲跌慣例為
        <span className="up">紅漲</span>／<span className="down">綠跌</span>。
      </p>
      {open && (
        <>
          <h3>分類規則（台股、美股同一套）</h3>
          <p style={{ fontSize: 14 }}>
            相對強弱 RS＝板塊漲跌幅 − 基準指數同期漲跌幅，單位為百分點（台股基準為加權指數、美股基準為
            S&P 500）：<b>強勢</b>＝近 5 日與近 20 日 RS 都 ≥ 0；<b>轉強</b>＝近
            20 日 RS &lt; 0、近 5 日 RS ≥ 0（短線由弱轉強）；<b>轉弱</b>＝近 20
            日 RS ≥ 0、近 5 日 RS &lt; 0；<b>弱勢</b>＝兩者都 &lt;
            0。總表先依分類（強勢→轉強→轉弱→弱勢）、同分類再依近 20 日 RS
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
            總表的法人欄為外資＋投信買賣超合計（張），與排行頁連買／連賣同一口徑，與資金流向分布的三方金額口徑不同。
          </p>
          <h3 style={{ marginTop: 16 }}>美股口徑與來源</h3>
          <p style={{ fontSize: 14 }}>
            11 檔 GICS 板塊 SPDR ETF（XLK 科技、XLV 醫療、XLF 金融、XLE
            能源、XLB 原物料、XLI 工業、XLU 公用、XLP 必需消費、XLY
            非必需消費、XLRE 房地產、XLC 通訊服務）與 S&P 500 的 Yahoo
            Finance
            日線；板塊以該 ETF 為代表（每檔背後為該產業數十至上百檔股票），11
            檔 ETF 僅供顯示，不進觀察名單、模擬交易與口訣。13
            檔美股的板塊歸屬：科技 XLK＝NVDA、QCOM、AMD、AVGO、TSM、MSFT、AAPL、FTNT；通訊服務
            XLC＝GOOGL、META；非必需消費 XLY＝AMZN、TSLA；醫療
            XLV＝BIIB。燈號與台股共用同一套燈號引擎，逐條條件見觀察名單頁。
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
