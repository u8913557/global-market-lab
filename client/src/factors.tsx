import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { actionFields } from "./action-fields";
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import { chgCls, fmtInt, fmtPct, fmtPrice, fmtUsdValue } from "./shared";
import { WATCHLIST } from "./data";
import { qk } from "./query-keys";

const FIELDS = actionFields<typeof Actions>();

type FactorData = ApiResponse<typeof api, "getFactorScreener">;
type FactorRow = FactorData["rows"][number];
type FamilyKey = keyof FactorRow["familyScores"];

const FAMILY_LABELS: Record<FamilyKey, string> = {
  value: "價值",
  quality: "品質",
  growth: "成長",
  momentum: "動能",
  dividend: "股息",
  sentiment: "新聞情緒",
  risk: "風險",
};
const FAMILY_KEYS = Object.keys(FAMILY_LABELS) as FamilyKey[];

const DEFAULT_WEIGHTS: Record<FamilyKey, number> = {
  value: 20,
  quality: 15,
  growth: 15,
  momentum: 20,
  dividend: 10,
  sentiment: 10,
  risk: 10,
};

const NA = "—／待接資料";

function num(
  v: number | null | undefined,
  digits = 2,
  suffix = "",
): string {
  if (v == null) return NA;
  return `${v.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}${suffix}`;
}

function pctOrNa(v: number | null | undefined): string {
  return v == null ? NA : fmtPct(v);
}

function FactorItem({
  label,
  value,
  cls,
}: {
  label: string;
  value: string;
  cls?: string;
}) {
  return (
    <div className="stat" style={{ textAlign: "left", padding: "8px 10px" }}>
      <div className="l">{label}</div>
      <div className={cls} style={{ fontSize: 15, fontWeight: 700 }}>
        {value}
      </div>
    </div>
  );
}

function FactorDetail({
  row,
  bwibbuDate,
  weights,
}: {
  row: FactorRow;
  bwibbuDate: string | null;
  weights: Record<FamilyKey, number>;
}) {
  const usedSet = new Set(row.familiesUsed);
  const denom = FAMILY_KEYS.reduce(
    (s, k) => s + (usedSet.has(k) ? weights[k] : 0),
    0,
  );
  return (
    <div>
      <h3 style={{ marginTop: 2 }}>家族分數（{WATCHLIST.length} 檔橫斷面百分位，0–100）</h3>
      <div className="stat-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
        {FAMILY_KEYS.map((k) => {
          const score = row.familyScores[k];
          const used = usedSet.has(k);
          return (
            <div key={k} className="stat" style={{ textAlign: "left", padding: "8px 10px" }}>
              <div className="l">
                {FAMILY_LABELS[k]}
                {used && denom > 0
                  ? `・計分權重 ${(((weights[k] ?? 0) / denom) * 100).toFixed(1)}%`
                  : score != null
                    ? "・未計入（權重 0）"
                    : "・未參與計分"}
              </div>
              <div style={{ fontSize: 17, fontWeight: 900 }}>
                {score != null ? score.toFixed(1) : NA}
              </div>
            </div>
          );
        })}
      </div>
      <p className="sub" style={{ margin: "6px 0 12px" }}>
        複合分數＝有參與家族的分數以權重平均（不可用的家族不計入，權重以可用家族重新歸一化）。
      </p>

      <h3>因子明細</h3>
      <div className="stat-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
        <FactorItem label="動能・20 日報酬" value={pctOrNa(row.mom20)} cls={chgCls(row.mom20)} />
        <FactorItem label="動能・60 日報酬" value={pctOrNa(row.mom60)} cls={chgCls(row.mom60)} />
        <FactorItem label="動能・120 日報酬" value={pctOrNa(row.mom120)} cls={chgCls(row.mom120)} />
        <FactorItem label="RSI（14）" value={num(row.rsi14, 1)} />
        <FactorItem
          label="MACD（12,26,9）柱"
          value={row.macdHist == null ? NA : `${row.macdHist >= 0 ? "+" : "−"}${Math.abs(row.macdHist).toFixed(3)}`}
          cls={chgCls(row.macdHist)}
        />
        <FactorItem label="MACD DIF／DEA" value={row.macdDif == null || row.macdDea == null ? NA : `${row.macdDif.toFixed(3)}／${row.macdDea.toFixed(3)}`} />
        <FactorItem label="股價 vs MA20" value={pctOrNa(row.vsMa20Pct)} cls={chgCls(row.vsMa20Pct)} />
        <FactorItem label="股價 vs MA60" value={pctOrNa(row.vsMa60Pct)} cls={chgCls(row.vsMa60Pct)} />
        <FactorItem label="MA20／MA60" value={row.ma20 == null || row.ma60 == null ? NA : `${fmtPrice(row.ma20)}／${fmtPrice(row.ma60)}`} />
        <FactorItem label="ATR（14）" value={row.atr14 == null ? NA : `${num(row.atr14)}（${num(row.atrPct, 2, "%")}）`} />
        <FactorItem label="歷史波動率（20 日年化）" value={num(row.hv20, 1, "%")} />
        <FactorItem label="20 日平均成交量" value={row.avgVolLots20 == null ? NA : `${fmtInt(row.avgVolLots20)} 張`} />
        <FactorItem label="20 日平均成交金額" value={row.avgValueYi20 == null ? NA : `${num(row.avgValueYi20)} 億`} />
        <FactorItem label="Beta（對加權指數）" value={num(row.beta)} />
        <FactorItem label="最大回撤（歷史窗口）" value={row.maxDrawdownPct == null ? NA : fmtPct(row.maxDrawdownPct)} cls={chgCls(row.maxDrawdownPct)} />
        <FactorItem label="本益比 PE（BWIBBU）" value={num(row.pe)} />
        <FactorItem label="股價淨值比 PB（BWIBBU）" value={num(row.pb)} />
        <FactorItem label="殖利率（BWIBBU）" value={num(row.bwYield, 2, "%")} />
        <FactorItem
          label="股息殖利率（行事曆・近一年）"
          value={row.divYield == null ? NA : `${num(row.divYield, 2, "%")}（配息 ${row.divPayouts1y ?? 0} 次・合計 ${num(row.divAmount1y)} 元）`}
        />
        <FactorItem label="配息穩定度（近 3 年變異係數）" value={row.divCv == null ? NA : row.divCv.toFixed(3)} />
        <FactorItem
          label="新聞情緒（MOPS 公告 AI 分數）"
          value={row.sentimentScore == null ? NA : `${row.sentimentScore.toFixed(1)} 分（${row.sentimentCount} 則・最新 ${row.sentimentLatestDate ?? "—"}）`}
          cls={chgCls(row.sentimentScore)}
        />
        <FactorItem label="品質（ROE／ROA）" value={NA} />
        <FactorItem label="成長（EPS／營收成長）" value={NA} />
      </div>
      <p className="sub" style={{ margin: "8px 0 0" }}>
        資料日期 {row.dataDate}・共 {row.sessions} 個交易日
        {bwibbuDate ? `・BWIBBU 資料日期 ${bwibbuDate}` : ""}
        {row.market === "otc" ? "・櫃買（無逐日 OHLC，ATR 不可用）" : ""}
      </p>
      {row.unavailable.length > 0 && (
        <div className="note-box">
          本檔不可用的因子：{row.unavailable.join("；")}
        </div>
      )}
    </div>
  );
}

/* ---------- 美股縮減版 （動能/波動/技術面 三家族） ---------- */

type UsFactorData = ApiResponse<typeof api, "getUsFactorScreener">;
type UsFactorRow = UsFactorData["rows"][number];
type UsFamilyKey = keyof UsFactorRow["familyScores"];

const US_FAMILY_LABELS: Record<UsFamilyKey, string> = {
  momentum: "動能",
  volatility: "波動",
  technical: "技術面",
};
const US_FAMILY_KEYS = Object.keys(US_FAMILY_LABELS) as UsFamilyKey[];
const US_DEFAULT_WEIGHTS: Record<UsFamilyKey, number> = {
  momentum: 34,
  volatility: 33,
  technical: 33,
};

function UsFactorDetail({ row }: { row: UsFactorRow }) {
  const usedSet = new Set(row.familiesUsed);
  return (
    <div>
      <h3 style={{ marginTop: 2 }}>
        家族分數（14 檔橫斷面百分位，0–100）
      </h3>
      <div
        className="stat-grid"
        style={{
          gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
        }}
      >
        {US_FAMILY_KEYS.map((k) => {
          const score = row.familyScores[k];
          return (
            <div
              key={k}
              className="stat"
              style={{ textAlign: "left", padding: "8px 10px" }}
            >
              <div className="l">
                {US_FAMILY_LABELS[k]}
                {usedSet.has(k) ? "・有參與計分" : "・未參與計分"}
              </div>
              <div style={{ fontSize: 17, fontWeight: 900 }}>
                {score != null ? score.toFixed(1) : NA}
              </div>
            </div>
          );
        })}
      </div>
      <p className="sub" style={{ margin: "6px 0 12px" }}>
        波動家族以低波動為高分（ATR 占收盤比與 20 日歷史波動率越低分數越高）。
      </p>
      <h3>因子明細</h3>
      <div
        className="stat-grid"
        style={{
          gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
        }}
      >
        <FactorItem label="動能・20 日報酬" value={pctOrNa(row.mom20)} cls={chgCls(row.mom20)} />
        <FactorItem label="動能・60 日報酬" value={pctOrNa(row.mom60)} cls={chgCls(row.mom60)} />
        <FactorItem label="動能・120 日報酬" value={pctOrNa(row.mom120)} cls={chgCls(row.mom120)} />
        <FactorItem label="RSI（14）" value={num(row.rsi14, 1)} />
        <FactorItem
          label="MACD（12,26,9）柱"
          value={row.macdHist == null ? NA : `${row.macdHist >= 0 ? "+" : "−"}${Math.abs(row.macdHist).toFixed(3)}`}
          cls={chgCls(row.macdHist)}
        />
        <FactorItem label="MACD DIF／DEA" value={row.macdDif == null || row.macdDea == null ? NA : `${row.macdDif.toFixed(3)}／${row.macdDea.toFixed(3)}`} />
        <FactorItem label="股價 vs MA20" value={pctOrNa(row.vsMa20Pct)} cls={chgCls(row.vsMa20Pct)} />
        <FactorItem label="股價 vs MA60" value={pctOrNa(row.vsMa60Pct)} cls={chgCls(row.vsMa60Pct)} />
        <FactorItem label="MA20／MA60" value={row.ma20 == null || row.ma60 == null ? NA : `${fmtPrice(row.ma20)}／${fmtPrice(row.ma60)}`} />
        <FactorItem label="ATR（14）" value={row.atr14 == null ? NA : `${num(row.atr14)}（${num(row.atrPct, 2, "%")}）`} />
        <FactorItem label="歷史波動率（20 日年化）" value={num(row.hv20, 1, "%")} />
        <FactorItem label="20 日平均成交量" value={row.avgVolShares20 == null ? NA : `${fmtInt(row.avgVolShares20)} 股`} />
        <FactorItem label="20 日平均成交金額" value={row.avgValueUsd20 == null ? NA : fmtUsdValue(row.avgValueUsd20)} />
      </div>
      <p className="sub" style={{ margin: "8px 0 0" }}>
        資料日期 {row.dataDate}（美東）・共 {row.sessions} 個交易日・價格為美元
      </p>
      {row.unavailable.length > 0 && (
        <div className="note-box">
          本檔不可用的因子：{row.unavailable.join("；")}
        </div>
      )}
    </div>
  );
}

function UsFactorScreenerContent() {
  const [draftWeights, setDraftWeights] =
    useState<Record<UsFamilyKey, number>>(US_DEFAULT_WEIGHTS);
  const [weights, setWeights] =
    useState<Record<UsFamilyKey, number>>(US_DEFAULT_WEIGHTS);
  const [expanded, setExpanded] = useState<string>("");

  const query = useQuery({
    queryKey: qk.usFactorScreener(JSON.stringify(weights)),
    queryFn: () => api.getUsFactorScreener({ weights }),
  });
  const data = query.data;
  const weightsDirty = US_FAMILY_KEYS.some(
    (k) => draftWeights[k] !== weights[k],
  );

  return (
    <>
      <p className="sub">
        因子 Pipeline 美股縮減版：14 檔美股觀察股逐檔計算 Yahoo Finance
        日線可支撐的三個家族——動能（20／60／120 日報酬）、波動（ATR
        占收盤比、20 日歷史波動率，低波動高分）、技術面（RSI、MACD
        與股價相對 MA20／MA60），各家族以 14 檔橫斷面百分位排名標準化後加權成複合分數。
        資料日期 {data?.asOfDate ? `${data.asOfDate}（美東）` : "—"}・價格為美元
      </p>
      <div className="disclaimer">
        價值／品質／成長／新聞情緒四個家族沒有美股財報與公告情緒來源，本版不做、不給假分數；
        權重只是架構示範，未經回測驗證。本頁為紙上研究與選股參考，不做真實交易、不給買賣建議。
      </div>

      <h3>家族權重（%）</h3>
      <div className="strat-grid" style={{ marginBottom: 4 }}>
        {US_FAMILY_KEYS.map((k) => (
          <label key={k} className="strat-field">
            <span>{US_FAMILY_LABELS[k]}</span>
            <input
              type="number"
              {...FIELDS.getUsFactorScreener.weights[k]}
              aria-label={`${US_FAMILY_LABELS[k]}權重`}
              value={draftWeights[k]}
              onChange={(e) =>
                setDraftWeights((w) => ({
                  ...w,
                  [k]: Number(e.target.value),
                }))
              }
            />
          </label>
        ))}
      </div>
      <div
        style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0 14px" }}
      >
        <button
          type="button"
          className="refresh-btn"
          disabled={!weightsDirty}
          onClick={() => setWeights(draftWeights)}
        >
          套用權重重算
        </button>
        <button
          type="button"
          className="refresh-btn"
          onClick={() => {
            setDraftWeights(US_DEFAULT_WEIGHTS);
            setWeights(US_DEFAULT_WEIGHTS);
          }}
        >
          恢復預設權重（34／33／33）
        </button>
      </div>

      {query.isLoading ? (
        <p className="sub">因子計算中…（逐檔抓取近一年日線）</p>
      ) : query.isError ? (
        <p className="sub">因子資料暫時無法取得，請稍後重新整理。</p>
      ) : data && !data.ok ? (
        <p className="sub">{data.message}</p>
      ) : data ? (
        <>
          <p className="sub">
            共 {data.rows.length} 檔・依複合分數排序
          </p>
          {data.rows.map((row, i) => {
            const open = expanded === row.symbol;
            return (
              <div className="xrow" key={row.symbol}>
                <button
                  type="button"
                  className="xhead"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? "" : row.symbol)}
                >
                  <span
                    className={`rank-no${i < 3 && row.composite != null ? " hot" : ""}`}
                  >
                    {i + 1}
                  </span>
                  <span>
                    <span className="stk-name">{row.name}</span>{" "}
                    <span className="stk-code">{row.symbol}・美股</span>
                  </span>
                  <span className="stk-right">
                    <span className="p num">
                      {row.close != null ? fmtPrice(row.close) : "—"}
                    </span>
                    <span className="c" style={{ display: "block" }}>
                      複合{" "}
                      {row.composite != null ? row.composite.toFixed(1) : "—"}
                      ・{row.dataDate}
                    </span>
                  </span>
                  <span className="chev">{open ? "▾" : "▸"}</span>
                </button>
                <div
                  className="wr-progress"
                  role="img"
                  aria-label={`複合分數 ${row.composite != null ? row.composite.toFixed(1) : "無"}`}
                >
                  <i style={{ width: `${row.composite ?? 0}%` }} />
                </div>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "4px 14px",
                    fontSize: 12.5,
                    color: "var(--dim)",
                    padding: "0 2px 8px",
                  }}
                >
                  {US_FAMILY_KEYS.map((k) => (
                    <span key={k}>
                      {US_FAMILY_LABELS[k]}{" "}
                      <b style={{ color: "var(--text)" }}>
                        {row.familyScores[k] != null
                          ? row.familyScores[k]?.toFixed(1)
                          : "—"}
                      </b>
                    </span>
                  ))}
                  <span>
                    參與計分：
                    {row.familiesUsed.length > 0
                      ? row.familiesUsed
                          .map((k) => US_FAMILY_LABELS[k as UsFamilyKey])
                          .join("、")
                      : "無"}
                  </span>
                </div>
                {open && (
                  <div className="xbody">
                    <UsFactorDetail row={row} />
                  </div>
                )}
              </div>
            );
          })}
          <div className="note-box">
            計分方式：每個家族的組成因子先在 14 檔之間換成百分位分數（0–100，並列同分），
            家族分數為其組成因子的平均——動能＝20／60／120 日報酬；波動＝ATR
            占收盤比與 20 日年化歷史波動率（越低越高分）；技術面＝RSI（14）、MACD
            柱、股價相對 MA20／MA60 的乖離。RSI、MACD 與深入區使用同一指標工廠實作，數值一致。
          </div>
        </>
      ) : null}
    </>
  );
}

export function FactorScreenerContent() {
  const [market, setMarket] = useState<"tw" | "us">("tw");
  const [draftWeights, setDraftWeights] =
    useState<Record<FamilyKey, number>>(DEFAULT_WEIGHTS);
  const [weights, setWeights] =
    useState<Record<FamilyKey, number>>(DEFAULT_WEIGHTS);
  const [mom20Min, setMom20Min] = useState("");
  const [rsiMax, setRsiMax] = useState("");
  const [compositeMin, setCompositeMin] = useState("");
  const [expanded, setExpanded] = useState<string>("");

  const query = useQuery({
    queryKey: qk.factorScreener(JSON.stringify(weights)),
    queryFn: () => api.getFactorScreener({ weights }),
    enabled: market === "tw",
  });
  const data = query.data;

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    const m = mom20Min.trim() === "" ? null : Number(mom20Min);
    const r = rsiMax.trim() === "" ? null : Number(rsiMax);
    const c = compositeMin.trim() === "" ? null : Number(compositeMin);
    return all.filter((row) => {
      if (m != null && Number.isFinite(m) && (row.mom20 == null || row.mom20 <= m))
        return false;
      if (r != null && Number.isFinite(r) && (row.rsi14 == null || row.rsi14 >= r))
        return false;
      if (
        c != null &&
        Number.isFinite(c) &&
        (row.composite == null || row.composite < c)
      )
        return false;
      return true;
    });
  }, [data, mom20Min, rsiMax, compositeMin]);

  const weightsDirty = FAMILY_KEYS.some((k) => draftWeights[k] !== weights[k]);

  const marketSeg = (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
      <span className="seg-lab" aria-hidden="true">
        市場
      </span>
      <div className="seg" role="group" aria-label="市場切換">
        <button
          type="button"
          className={market === "tw" ? "on" : ""}
          aria-pressed={market === "tw"}
          onClick={() => setMarket("tw")}
        >
          台股（{WATCHLIST.length} 檔）
        </button>
        <button
          type="button"
          className={market === "us" ? "on" : ""}
          aria-pressed={market === "us"}
          onClick={() => setMarket("us")}
        >
          美股（14 檔）
        </button>
      </div>
    </div>
  );
  if (market === "us") {
    return (
      <>
        {marketSeg}
        <UsFactorScreenerContent />
      </>
    );
  }

  return (
    <>
      {marketSeg}
      <p className="sub">
        因子 Pipeline：{WATCHLIST.length} 檔觀察名單（16 檔持有＋{WATCHLIST.length - 16} 檔自選觀察股）逐檔計算同一組因子，
        各因子家族以 {WATCHLIST.length} 檔橫斷面百分位排名標準化後加權成複合分數。資料日期{" "}
        {data?.asOfDate ? data.asOfDate : "—"}
        {data?.bwibbuDate ? `・BWIBBU ${data.bwibbuDate}` : ""}
        ・因子結果快取 30 分鐘
      </p>
      <div className="disclaimer">
        權重只是架構示範，未經回測驗證。品質與成長因子目前無財報來源（待接資料），不參與計分；
        計分與權重歸一化方式見下方「計分方式」說明，每檔有參與的家族列在明細中。
        本頁為紙上研究與選股參考，不做真實交易、不給買賣建議。
      </div>

      <h3>家族權重（%）</h3>
      <div className="strat-grid" style={{ marginBottom: 4 }}>
        {FAMILY_KEYS.map((k) => (
          <label key={k} className="strat-field">
            <span>{FAMILY_LABELS[k]}</span>
            <input
              type="number"
              {...FIELDS.getFactorScreener.weights[k]}
              aria-label={`${FAMILY_LABELS[k]}權重`}
              value={draftWeights[k]}
              onChange={(e) =>
                setDraftWeights((w) => ({
                  ...w,
                  [k]: Number(e.target.value),
                }))
              }
            />
          </label>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0 14px" }}>
        <button
          type="button"
          className="refresh-btn"
          disabled={!weightsDirty}
          onClick={() => setWeights(draftWeights)}
        >
          套用權重重算
        </button>
        <button
          type="button"
          className="refresh-btn"
          onClick={() => {
            setDraftWeights(DEFAULT_WEIGHTS);
            setWeights(DEFAULT_WEIGHTS);
          }}
        >
          恢復預設權重（20／15／15／20／10／10／10）
        </button>
      </div>

      <h3>因子門檻篩選</h3>
      <div className="strat-grid" style={{ marginBottom: 6 }}>
        <label className="strat-field">
          <span>動能 20 日報酬 ＞（%）</span>
          <input
            type="number"
            aria-label="動能 20 日報酬下限"
            value={mom20Min}
            onChange={(e) => setMom20Min(e.target.value)}
            placeholder="不限"
          />
        </label>
        <label className="strat-field">
          <span>RSI（14）＜</span>
          <input
            type="number"
            aria-label="RSI 上限"
            value={rsiMax}
            onChange={(e) => setRsiMax(e.target.value)}
            placeholder="不限"
          />
        </label>
        <label className="strat-field">
          <span>複合分數 ≥</span>
          <input
            type="number"
            aria-label="複合分數下限"
            value={compositeMin}
            onChange={(e) => setCompositeMin(e.target.value)}
            placeholder="不限"
          />
        </label>
        {(mom20Min || rsiMax || compositeMin) && (
          <button
            type="button"
            className="refresh-btn"
            onClick={() => {
              setMom20Min("");
              setRsiMax("");
              setCompositeMin("");
            }}
          >
            清除篩選
          </button>
        )}
      </div>

      {query.isLoading ? (
        <p className="sub">因子計算中…（逐檔抓取歷史與公告情緒，首次較慢）</p>
      ) : query.isError ? (
        <p className="sub">因子資料暫時無法取得，請稍後重新整理。</p>
      ) : data && !data.ok ? (
        <p className="sub">{data.message}</p>
      ) : data ? (
        <>
          <p className="sub">
            符合 {rows.length}／{data.rows.length} 檔・依複合分數排序
            {!data.sentimentOk
              ? "・本次 AI 情緒評分未回應，新聞情緒全數標示不可用"
              : ""}
          </p>
          {rows.length === 0 ? (
            <p className="sub">沒有符合目前門檻的股票，放寬門檻再試。</p>
          ) : (
            rows.map((row, i) => {
              const open = expanded === row.symbol;
              return (
                <div className="xrow" key={row.symbol}>
                  <button
                    type="button"
                    className="xhead"
                    aria-expanded={open}
                    onClick={() => setExpanded(open ? "" : row.symbol)}
                  >
                    <span className={`rank-no${i < 3 && row.composite != null ? " hot" : ""}`}>
                      {i + 1}
                    </span>
                    <span>
                      <span className="stk-name">{row.name}</span>{" "}
                      <span className="stk-code">
                        {row.symbol}
                        {row.isRealHolding ? "・持有" : "・觀察名單"}
                      </span>
                    </span>
                    <span className="stk-right">
                      <span className="p num">
                        {row.close != null ? fmtPrice(row.close) : "—"}
                      </span>
                      <span className="c" style={{ display: "block" }}>
                        複合{" "}
                        {row.composite != null ? row.composite.toFixed(1) : "—"}
                        ・{row.dataDate}
                      </span>
                    </span>
                    <span className="chev">{open ? "▾" : "▸"}</span>
                  </button>
                  <div
                    className="wr-progress"
                    role="img"
                    aria-label={`複合分數 ${row.composite != null ? row.composite.toFixed(1) : "無"}`}
                  >
                    <i style={{ width: `${row.composite ?? 0}%` }} />
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "4px 14px",
                      fontSize: 12.5,
                      color: "var(--dim)",
                      padding: "0 2px 8px",
                    }}
                  >
                    {FAMILY_KEYS.map((k) => (
                      <span key={k}>
                        {FAMILY_LABELS[k]}{" "}
                        <b style={{ color: "var(--text)" }}>
                          {row.familyScores[k] != null
                            ? row.familyScores[k]?.toFixed(1)
                            : "—"}
                        </b>
                      </span>
                    ))}
                    <span>
                      參與計分：
                      {row.familiesUsed.length > 0
                        ? row.familiesUsed
                            .map((k) => FAMILY_LABELS[k as FamilyKey])
                            .join("、")
                        : "無"}
                    </span>
                  </div>
                  {open && (
                    <div className="xbody">
                      <FactorDetail
                        row={row}
                        bwibbuDate={data.bwibbuDate}
                        weights={data.weightsUsed}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
          <div className="note-box">
            計分方式：每個家族的組成因子先在 {WATCHLIST.length} 檔之間換成百分位分數（0–100，並列同分），
            家族分數為其組成因子的平均——價值＝PE（越低越高分）、PB（越低越高分）、BWIBBU 殖利率；
            動能＝20／60／120 日報酬；股息＝行事曆近一年殖利率與配息穩定度（變異係數越小越高分）；
            新聞情緒＝近 45 天 MOPS 公告的 AI 情緒分數平均（無公告即不可用，不是 0 分）；
            風險＝最大回撤（越淺越高分）與 Beta 偏離 1 的程度（越接近越高分）。
            波動（ATR、歷史波動率）、流動性與技術因子只列明細、不在七大家族權重內。
            RSI、MACD 與深入區使用同一指標工廠實作，數值一致。
          </div>
        </>
      ) : null}
    </>
  );
}
