import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { REAL_HOLDINGS_1, WATCHLIST } from "./data";
import {
PageLink,
ProbBar,
VotesTable,
arrow,
chgCls,
fmtInt,
fmtPct,
fmtPrice,
fmtSigned,
useStockQuotes,
} from "./shared";
import { FIELDS } from "./fields.generated";
import {
  TechChart,
  type ChartAnnotation,
  type TechBar,
} from "./tech-chart";
import { IntradayCard, OrderBookCard, TradeDetailCard } from "./intraday";


type Ledger = ApiResponse<typeof api, "getLedger">;

function KeyLevelRow({
  label,
  kind,
  level,
  reference,
}: {
  label: string;
  kind: "support" | "resistance";
  // NOTE: the Space's 19:33 change named this field `pivots`, but the
  // engine's SrLevel carries the cluster pivot count as `touches`
  // (server schema: price / touches / lastDate / distancePct) — the
  // Space reads level.pivots and renders "undefined". Ported here
  // with the real field name so the count displays.
  level: { price: number; distancePct: number; touches: number } | null;
  reference: number;
}) {
  return (
    <div className="keyLevelRow">
      <span className={`keyLevelDot ${kind}`} aria-hidden>
        {kind === "support" ? "支" : "壓"}
      </span>
      <span className="keyLevelLabel">{label}</span>
      {level ? (
        <>
          <b>{fmtPrice(level.price)}</b>
          <span className="mutedText">
            {level.distancePct > 0 ? "高於" : "低於"}現價{" "}
            {Math.abs(level.distancePct).toFixed(2)}%
          </span>
          <span className="mutedText">樞紐 {level.touches} 個</span>
        </>
      ) : (
        <span className="mutedText">120 日內無明顯{kind === "support" ? "支撐" : "壓力"}位</span>
      )}
      <span className="mutedText keyLevelRef">基準價 {fmtPrice(reference)}</span>
    </div>
  );
}


// 證交所官方資料卡 (added 2026-12-12): 估值一行（本益比／殖利率／
// 股價淨值比，BWIBBU）、融資融券籌碼卡（融資餘額、較前日增減、
// 融券餘額、券資比，MI_MARGN）、月營收一行（最新月營收、年增、
// 月增，t187ap05_L）。讀本站資料庫（getFocusTwseExtras，最新快照
// 自動同步、歷史背景回補）；每處註明資料來源（證交所）與資料日期，
// ETF／上櫃／庫裡尚無的顯示缺資料與原因，不補造。
function TwseExtrasCard({ symbol }: { symbol: string }) {
  const query = useQuery({
    queryKey: ["focus-twse-extras", symbol],
    queryFn: () => api.getFocusTwseExtras({ symbol }),
    staleTime: 5 * 60 * 1000,
  });
  const d = query.data;
  const signedLots = (v: number | null): string =>
    v == null ? "—" : `${fmtSigned(v)} 張`;
  return (
    <section className="card" aria-label="估值、融資融券與月營收">
      <h3>估值・融資融券・月營收（證交所）</h3>
      {query.isPending ? (
        <p style={{ fontSize: 14 }}>證交所資料載入中…（讀本站資料庫）</p>
      ) : !d ? (
        <p style={{ fontSize: 14 }}>
          證交所資料暫時無法取得，請稍後重新整理。
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={() => void query.refetch()}
          >
            重新載入
          </button>
        </p>
      ) : (
        <>
          <p className="kv" style={{ margin: "2px 0 8px" }}>
            <b>估值</b>：
            {d.valuation ? (
              <>
                本益比{" "}
                <b className="num">
                  {d.valuation.pe != null
                    ? d.valuation.pe.toFixed(2)
                    : "—（證交所未公布）"}
                </b>
                ・殖利率{" "}
                <b className="num">
                  {d.valuation.dividendYield != null
                    ? `${d.valuation.dividendYield.toFixed(2)}%`
                    : "—"}
                </b>
                ・股價淨值比{" "}
                <b className="num">
                  {d.valuation.pb != null ? d.valuation.pb.toFixed(2) : "—"}
                </b>
                <span className="sub">
                  （{d.valuation.date}・{d.valuationNote}
                  {d.valuation.storedDays > 1
                    ? `・本站已存 ${d.valuation.storedDays} 個交易日歷史`
                    : ""}
                  ）
                </span>
              </>
            ) : (
              <span>{d.valuationNote}</span>
            )}
          </p>

          <h4 className="sim-h">融資融券</h4>
          {d.margin ? (
            <>
              <div className="tiles">
                <div className="tile">
                  <div className="lab">融資餘額</div>
                  <div className="val num" style={{ fontSize: 17 }}>
                    {d.margin.marginBalance != null
                      ? `${fmtInt(d.margin.marginBalance)} 張`
                      : "—"}
                  </div>
                  <div className="note">{d.margin.date}</div>
                </div>
                <div className="tile">
                  <div className="lab">較前日增減</div>
                  <div
                    className={`val num ${chgCls(d.margin.marginDelta)}`}
                    style={{ fontSize: 17 }}
                  >
                    {signedLots(d.margin.marginDelta)}
                  </div>
                  <div className="note">融資餘額變化</div>
                </div>
                <div className="tile">
                  <div className="lab">融券餘額</div>
                  <div className="val num" style={{ fontSize: 17 }}>
                    {d.margin.shortBalance != null
                      ? `${fmtInt(d.margin.shortBalance)} 張`
                      : "—"}
                  </div>
                  <div className="note">
                    較前日 {signedLots(d.margin.shortDelta)}
                  </div>
                </div>
                <div className="tile">
                  <div className="lab">券資比</div>
                  <div className="val num" style={{ fontSize: 17 }}>
                    {d.margin.shortMarginRatioPct != null
                      ? `${d.margin.shortMarginRatioPct.toFixed(2)}%`
                      : "—"}
                  </div>
                  <div className="note">融券 ÷ 融資餘額</div>
                </div>
              </div>
              <p className="sub" style={{ margin: "6px 0 8px" }}>
                {d.marginNote}・資料日期 {d.margin.date}
                {d.margin.storedDays > 1
                  ? `・本站已存 ${d.margin.storedDays} 個交易日歷史`
                  : ""}
              </p>
            </>
          ) : (
            <p style={{ fontSize: 14 }}>{d.marginNote}</p>
          )}

          <p className="kv" style={{ margin: "2px 0 8px" }}>
            <b>月營收</b>：
            {d.revenue ? (
              <>
                {d.revenue.yearMonth} 營收{" "}
                <b className="num">
                  {d.revenue.revenueYi != null
                    ? `${d.revenue.revenueYi.toLocaleString("en-US", { maximumFractionDigits: 2 })} 億元`
                    : "—"}
                </b>
                ・年增{" "}
                <b className={`num ${chgCls(d.revenue.yoyPct)}`}>
                  {fmtPct(d.revenue.yoyPct, 1)}
                </b>
                ・月增{" "}
                <b className={`num ${chgCls(d.revenue.momPct)}`}>
                  {fmtPct(d.revenue.momPct, 1)}
                </b>
                ・累計年增{" "}
                <span className={`num ${chgCls(d.revenue.cumYoyPct)}`}>
                  {fmtPct(d.revenue.cumYoyPct, 1)}
                </span>
                <span className="sub">
                  （資料年月 {d.revenue.yearMonth}
                  {d.revenue.reportDate
                    ? `・出表日期 ${d.revenue.reportDate}`
                    : ""}
                  ・{d.revenueNote}）
                </span>
              </>
            ) : (
              <span>{d.revenueNote}</span>
            )}
          </p>
        </>
      )}
    </section>
  );
}


export function FocusPage({
  ledger,
  onGoGuide,
}: {
  ledger: Ledger | undefined;
  onGoGuide?: () => void;
}) {
  const queryClient = useQueryClient();
  const focusState = useQuery({
    queryKey: ["focus-state"],
    queryFn: () => api.getFocus({}),
  });
  const [picked, setPicked] = useState<string | null>(null);
  const symbol = picked ?? focusState.data?.symbol ?? "0050";

  const detail = useQuery({
    queryKey: ["focus-detail", symbol],
    queryFn: () => api.getFocusDetail({ symbol }),
  });
  const d = detail.data;

  // Chart annotations: this stock's hits from the two daily scans
  // (same query keys as the 觀察名單 sections, so the cache is
  // shared). Facts only — the scans' own kinds, dates and notes,
  // drawn onto the candles by TechChart; nothing is recomputed or
  // re-judged here. The nearest support / resistance levels come
  // from getFocusDetail.supportResistance (scanSrVol over this
  // stock's own bars) and are drawn as dashed level lines.
  const patternScanQ = useQuery({
    queryKey: ["patternScan"],
    queryFn: () => api.getPatternScan({}),
    staleTime: 5 * 60 * 1000,
  });
  const srVolScanQ = useQuery({
    queryKey: ["srVolScan"],
    queryFn: () => api.getSrVolScan({}),
    staleTime: 5 * 60 * 1000,
  });
  const chartAnnotations = useMemo<ChartAnnotation[]>(() => {
    const out: ChartAnnotation[] = [];
    for (const s of patternScanQ.data?.signals ?? []) {
      if (s.symbol !== symbol) continue;
      out.push({
        kind: s.kind,
        group: s.category === "divergence" ? "divergence" : "pattern",
        date: s.date,
        note: s.note,
        anchorDate: s.anchorDate,
      });
    }
    for (const s of srVolScanQ.data?.signals ?? []) {
      if (s.symbol !== symbol) continue;
      out.push({
        kind: s.kind,
        group: "alert",
        date: s.date,
        note: s.note,
        anchorDate: null,
      });
    }
    return out;
  }, [patternScanQ.data, srVolScanQ.data, symbol]);
  const chartLevels = useMemo(
    () =>
      d?.supportResistance
        ? {
            support: d.supportResistance.support?.price ?? null,
            resistance: d.supportResistance.resistance?.price ?? null,
          }
        : null,
    [d],
  );

  const stockQuotes = useStockQuotes();
  const pricedQuotes = stockQuotes?.quotes ?? ledger?.quotes;
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, NonNullable<Ledger>["quotes"][number]>();
    for (const q of pricedQuotes ?? []) map.set(q.symbol, q);
    return map;
  }, [pricedQuotes]);

  const symbolMut = useMutation({
    mutationFn: async (s: string) => await api.setFocusSymbol({ symbol: s }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["focus-state"] });
    },
  });

  const [targetInput, setTargetInput] = useState("");
  const [targetError, setTargetError] = useState("");
  useEffect(() => {
    setTargetInput(d?.targetPrice != null ? String(d.targetPrice) : "");
    setTargetError("");
  }, [symbol, d?.targetPrice]);

  const targetMut = useMutation({
    mutationFn: async (targetPrice: number | null) =>
      await api.setFocusTarget({ symbol, targetPrice }),
    onError: (err) =>
      setTargetError(
        err instanceof Error ? err.message : "目標價儲存失敗，請再試一次。",
      ),
    onSuccess: (res) => {
      if (!res.ok) {
        setTargetError(res.message);
        return;
      }
      setTargetError("");
      queryClient.invalidateQueries({ queryKey: ["focus-detail", symbol] });
      queryClient.invalidateQueries({ queryKey: ["focus-state"] });
    },
  });

  const techBars = useMemo<TechBar[]>(
    () =>
      (d?.bars ?? []).map((b) => ({
        date: b.date,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        changePct: b.changePct,
        volume: b.volumeLots,
        ma5: b.ma5,
        ma10: b.ma10,
        ma20: b.ma20,
        ma60: b.ma60,
        k: b.k,
        d: b.d,
        rsi: b.rsi,
        dif: b.dif,
        dea: b.dea,
        hist: b.hist,
      })),
    [d],
  );

  const q = quotesBySymbol.get(symbol) ?? d?.quote ?? null;
  const price = q?.latest ?? null;
  const real = REAL_HOLDINGS_1[symbol];
  const holdingMv = real && price != null ? real.shares * price : null;
  const holdingCost = real ? real.shares * real.avgCost : null;
  const holdingPnl =
    holdingMv != null && holdingCost != null ? holdingMv - holdingCost : null;
  const holdingPnlPct =
    holdingPnl != null && holdingCost != null && holdingCost > 0
      ? (holdingPnl / holdingCost) * 100
      : null;

  const target = d?.targetPrice ?? null;
  const gapPct =
    target != null && price != null && price > 0
      ? ((target - price) / price) * 100
      : null;

  const modelDir =
    d?.model == null
      ? ""
      : d.model.probability >= 55
        ? "up"
        : d.model.probability <= 45
          ? "down"
          : "flat";

  const saveTarget = () => {
    const v = Number(targetInput);
    if (!targetInput.trim() || !Number.isFinite(v) || v <= 0) {
      setTargetError("請輸入大於 0 的目標價，或用「清除目標」移除。");
      return;
    }
    targetMut.mutate(v);
  };

  return (
    <div className="wrap">
      <section className="card" aria-label="選擇專注標的">
        <h2>專注模式</h2>
        <p className="sub">
          從 {WATCHLIST.length}{" "}
          檔觀察名單挑一檔深度追蹤；選擇會記住，下次開啟直接回到這檔。
        </p>
        <div className="focus-select-row">
          <label className="focus-select-label" htmlFor="focus-symbol-select">
            專注標的
          </label>
          <select
            id="focus-symbol-select"
            className="focus-select"
            aria-label="選擇專注標的"
            value={symbol}
            onChange={(e) => {
              setPicked(e.target.value);
              symbolMut.mutate(e.target.value);
            }}
          >
            {WATCHLIST.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} {s.name}
                {REAL_HOLDINGS_1[s.code] ? "（持有）" : ""}
              </option>
            ))}
          </select>
          {(() => {
            const sq = quotesBySymbol.get(symbol);
            return (
              <span className="focus-select-price num">
                {sq?.latest != null ? fmtPrice(sq.latest) : "—"}{" "}
                <span className={chgCls(sq?.changePct)}>
                  {fmtPct(sq?.changePct ?? null)}
                </span>
              </span>
            );
          })()}
        </div>
      </section>

      {!d?.ok && q?.latest != null && (
        <section className="card" aria-label="專注標的總覽">
          <h2>{q.name} <span className="stk-code">{symbol}</span></h2>
          <div className="tiles">
            <div className="tile">
              <div className="lab">最新報價</div>
              <div className="val num">{fmtPrice(q.latest)}</div>
              <div className="note">{q.tradeDate} {q.tradeTime}・證交所行情</div>
            </div>
            <div className="tile">
              <div className="lab">漲跌幅</div>
              <div className={`val num ${chgCls(q.changePct)}`}>{fmtPct(q.changePct)}</div>
            </div>
          </div>
        </section>
      )}

      {detail.isPending && (
        <section className="card">
          <p style={{ fontSize: 14 }}>
            專注資料載入中…（逐日行情、法人籌碼與融資餘額即時彙整）
          </p>
        </section>
      )}

      {d && !d.ok && (
        <section className="card">
          <h3>
            {d.name} {d.symbol}
          </h3>
          <p style={{ fontSize: 14 }}>{d.message}</p>
          <button
            type="button"
            className="refresh-btn"
            onClick={() => detail.refetch()}
          >
            重新載入
          </button>
        </section>
      )}

      {detail.isError && (
        <section className="card">
          <h3>專注資料載入失敗</h3>
          <p style={{ fontSize: 14 }}>
            資料下載時發生錯誤，暫時無法顯示結果
            {detail.error instanceof Error && detail.error.message
              ? `（${detail.error.message}）`
              : ""}
            ，請重新載入。
          </p>
          <button
            type="button"
            className="refresh-btn"
            disabled={detail.isFetching}
            onClick={() => detail.refetch()}
          >
            {detail.isFetching ? "重新載入中…" : "重新載入"}
          </button>
        </section>
      )}

      {d && d.ok && (
        <>
          {/* ======= Header: quote + holding + target ======= */}
          <section className="card" aria-label="專注標的總覽">
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "6px 16px",
                alignItems: "baseline",
              }}
            >
              <h2 style={{ margin: 0 }}>
                {d.name} <span className="stk-code">{d.symbol}</span>
              </h2>
              <span className="tag">{d.market === "otc" ? "上櫃" : "上市"}</span>
              {d.isRealHolding ? (
                <span className="tag ok">持有</span>
              ) : (
                <span className="tag mid">觀察名單（未持有真實部位）</span>
              )}
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "4px 22px",
                alignItems: "baseline",
                marginTop: 8,
              }}
            >
              <span className="num" style={{ fontSize: 34, fontWeight: 900 }}>
                {price != null ? fmtPrice(price) : "—"}
              </span>
              <span
                className={`num ${chgCls(q?.changePct)}`}
                style={{ fontSize: 17, fontWeight: 700 }}
              >
                {arrow(q?.changePct)}
                {q?.change != null
                  ? `${q.change > 0 ? "+" : q.change < 0 ? "−" : ""}${fmtPrice(Math.abs(q.change))}`
                  : "—"}（
                {fmtPct(q?.changePct ?? null)}）
              </span>
              <span style={{ color: "var(--dim)", fontSize: 13 }}>
                {q
                  ? `${q.tradeDate} ${q.tradeTime}・證交所即時行情`
                  : "行情待更新"}
              </span>
            </div>
            <div className="tiles" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
              <div className="tile">
                <div className="lab">開盤</div>
                <div className="val num">{q?.open != null ? fmtPrice(q.open) : "—"}</div>
                <div className="note">昨收 {q?.prevClose != null ? fmtPrice(q.prevClose) : "—"}</div>
              </div>
              <div className="tile">
                <div className="lab">最高／最低</div>
                <div className="val num" style={{ fontSize: 17 }}>
                  {q?.high != null ? fmtPrice(q.high) : "—"}／
                  {q?.low != null ? fmtPrice(q.low) : "—"}
                </div>
                <div className="note">當日盤中區間</div>
              </div>
            </div>

            <h3 className="sim-h">關鍵價位（近 120 日波段群聚）</h3>
            {d.supportResistance ? (
              <>
                <KeyLevelRow
                  label="支撐"
                  kind="support"
                  level={d.supportResistance.support}
                  reference={d.supportResistance.reference}
                />
                <KeyLevelRow
                  label="壓力"
                  kind="resistance"
                  level={d.supportResistance.resistance}
                  reference={d.supportResistance.reference}
                />
                <p className="kv" style={{ marginTop: 6 }}>
                  價位以 {d.supportResistance.basisDate} 以前近 120
                  日波段高低點群聚計算（距離以{" "}
                  {d.supportResistance.referenceLabel} 計）
                  {d.supportResistance.ohlc
                    ? ""
                    : "；這檔的日線來源只有收盤價，波段點以收盤價計算，不補造開高低。"}
                </p>
              </>
            ) : (
              <p className="kv" style={{ margin: "2px 0 8px" }}>
                歷史日線不足或來源暫時無法取得，尚無支撐壓力價位。
              </p>
            )}

            {real && (
              <>
                <h3 className="sim-h">我的持股（真實部位）</h3>
                <div className="pf-summary">
                  <div className="pf-box">
                    <div className="lab">持有股數</div>
                    <div className="val num" style={{ fontSize: 17 }}>
                      {fmtInt(real.shares)}
                    </div>
                    <div className="note">期初部位</div>
                  </div>
                  <div className="pf-box">
                    <div className="lab">平均成本</div>
                    <div className="val num" style={{ fontSize: 17 }}>
                      {fmtPrice(real.avgCost)}
                    </div>
                    <div className="note">成本合計 {holdingCost != null ? fmtInt(holdingCost) : "—"} 元</div>
                  </div>
                  <div className="pf-box">
                    <div className="lab">目前市值（元）</div>
                    <div className="val num" style={{ fontSize: 17 }}>
                      {holdingMv != null ? fmtInt(holdingMv) : "—"}
                    </div>
                    <div className="note">股數 × 最新價，即時計算</div>
                  </div>
                  <div className="pf-box">
                    <div className="lab">未實現損益（元）</div>
                    <div
                      className={`val num ${chgCls(holdingPnl)}`}
                      style={{ fontSize: 17 }}
                    >
                      {holdingPnl != null ? fmtSigned(holdingPnl) : "—"}
                    </div>
                    <div className="note">{fmtPct(holdingPnlPct)}（相對成本）</div>
                  </div>
                </div>
              </>
            )}

            <h3 className="sim-h">目標價（獲利目標）</h3>
            {target != null && price != null ? (
              <p className="kv" style={{ margin: "2px 0 8px" }}>
                目標 <b>{fmtPrice(target)}</b>・差距{" "}
                <b className={`num ${chgCls(gapPct)}`}>
                  {gapPct != null ? fmtPct(gapPct) : "—"}
                </b>
                {gapPct != null && gapPct <= 0
                  ? "（已達或超過目標）"
                  : gapPct != null
                    ? `（還差 ${fmtPrice(target - price)} 元）`
                    : ""}
              </p>
            ) : (
              <p className="kv" style={{ margin: "2px 0 8px" }}>
                尚未設定目標價。設定後會即時顯示目前價位與目標的差距。
              </p>
            )}
            <div
              style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
            >
              <label htmlFor="focus-target-input" style={{ fontSize: 13.5 }}>
                目標價（元）
              </label>
              <input
                id="focus-target-input"
                className="target-input num"
                inputMode="decimal"
                {...FIELDS.setFocusTarget.targetPrice}
                value={targetInput}
                onChange={(e) => setTargetInput(e.target.value)}
                placeholder="例如 100.00"
              />
              <button
                type="button"
                className="refresh-btn"
                disabled={targetMut.isPending}
                onClick={saveTarget}
              >
                {targetMut.isPending ? "儲存中…" : "儲存目標價"}
              </button>
              {target != null && (
                <button
                  type="button"
                  className="refresh-btn"
                  disabled={targetMut.isPending}
                  onClick={() => targetMut.mutate(null)}
                >
                  清除目標
                </button>
              )}
            </div>
            {targetError && (
              <p style={{ color: "var(--up)", fontSize: 13, margin: "6px 0 0" }} role="alert">
                {targetError}
              </p>
            )}
          </section>

          {/* ======= Intraday (Yahoo 1-minute) ======= */}
          <IntradayCard symbol={symbol} />

          {/* ======= 上下五檔委買委賣 (TWSE MIS, 即時/歷史) ======= */}
          <OrderBookCard symbol={symbol} />

          {/* ======= 前十筆成交明細 (分鐘彙整, 即時/歷史) ======= */}
          <TradeDetailCard symbol={symbol} />

          {/* ======= 估值・融資融券・月營收 (證交所官方資料) ======= */}
          <TwseExtrasCard symbol={symbol} />

          {/* ======= Chart ======= */}
          <section className="card" aria-label="股價走勢">
            <h3>{d.ohlc ? "K 線圖" : "收盤走勢"}</h3>
            <p className="sub">
              {d.historyNote}・均線、成交量與 KD／MACD／RSI
              副圖可切換；圖上記號為每日掃描結果與支撐／壓力水平線，各類可開關。
            </p>
            {techBars.length > 0 ? (
              <TechChart
                bars={techBars}
                ohlc={d.ohlc}
                volumeLabel="成交量（張）"
                defaultRange="3M"
                annotations={chartAnnotations}
                levels={chartLevels}
              />
            ) : (
              <p style={{ fontSize: 14 }}>走勢資料尚未取得。</p>
            )}
          </section>

          <div className="cols">
            <div>
              {/* ======= Indicators ======= */}
              <section className="card" aria-label="技術指標">
                <h3>技術指標</h3>
                <p className="sub">
                  {d.indicators
                    ? `最新數值（${d.indicators.asOf} 收盤）・與成績頁方法3相同的指標與投票規則；KD 以收盤區間近似（無盤中高低來源）`
                    : "指標資料待更新"}
                </p>
                {d.indicators ? (
                  <>
                    <VotesTable votes={d.indicators.votes} />
                    <table className="mini" style={{ marginTop: 10 }}>
                      <tbody>
                        <tr>
                          <th>MA60</th>
                          <td className="r num">
                            {d.indicators.ma60 != null ? fmtPrice(d.indicators.ma60) : "—"}
                          </td>
                          <th>布林上軌</th>
                          <td className="r num">{fmtPrice(d.indicators.bbUpper)}</td>
                        </tr>
                        <tr>
                          <th>布林中軌</th>
                          <td className="r num">{fmtPrice(d.indicators.ma20)}</td>
                          <th>布林下軌</th>
                          <td className="r num">{fmtPrice(d.indicators.bbLower)}</td>
                        </tr>
                        <tr>
                          <th>MACD 柱</th>
                          <td className={`r num ${chgCls(d.indicators.hist)}`}>
                            {d.indicators.hist >= 0 ? "+" : "−"}
                            {Math.abs(d.indicators.hist).toFixed(3)}
                          </td>
                          <th>股價 vs MA20</th>
                          <td className={`r num ${chgCls(price != null ? price - d.indicators.ma20 : null)}`}>
                            {price != null
                              ? fmtPct(((price - d.indicators.ma20) / d.indicators.ma20) * 100)
                              : "—"}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    <p className="kv" style={{ marginTop: 8 }}>
                      方法8・布林帶均值回歸（20 日、2σ）：{" "}
                      {d.indicators.bbCross === "down" ? (
                        <b className="up">下穿下軌・超賣偏漲</b>
                      ) : d.indicators.bbCross === "up" ? (
                        <b className="down">上穿上軌・超買偏跌</b>
                      ) : (
                        "未穿越軌道・無訊號"
                      )}
                      （%B {d.indicators.pctB.toFixed(2)}；與成績頁方法8、模擬交易布林帶帳戶同規則）
                    </p>
                  </>
                ) : (
                  <p style={{ fontSize: 14 }}>
                    歷史收盤不足或來源暫時無法取得，指標待更新。
                  </p>
                )}
              </section>

              {/* ======= Model probability ======= */}
              <section className="card" aria-label="個股模型機率">
                <h3>個股模型・次日上漲機率</h3>
                <p className="sub">
                  與排行頁連漲／連空榜同一模型；公式與權重只在「榜單與篩選說明」一處公布
                  {onGoGuide && (
                    <>
                      {" "}
                      <PageLink label="看模型說明 → 排行頁" onClick={onGoGuide} />
                    </>
                  )}
                </p>
                {d.model ? (
                  <>
                    <div
                      className={`pred-dir ${modelDir === "up" ? "up" : modelDir === "down" ? "down" : ""}`}
                    >
                      {modelDir === "up" ? "偏漲" : modelDir === "down" ? "偏跌" : "持平"}
                      ・上漲機率 {d.model.probability.toFixed(1)}%
                    </div>
                    <ProbBar probability={d.model.probability} direction={modelDir} />
                    <p className="sub" style={{ marginTop: 6 }}>
                      以近 {d.model.sessionsUsed} 個交易日全市場收盤資料計算・
                      連漲 {d.model.streakUp} 日／連跌 {d.model.streakDown} 日
                    </p>
                  </>
                ) : (
                  <p style={{ fontSize: 14 }}>模型機率待更新。</p>
                )}
              </section>
            </div>

            <div>
              {/* ======= Chips: institutional + margin ======= */}
              <section className="card" aria-label="法人與融資">
                <h3>法人動向與融資</h3>
                <p className="sub">
                  法人＝外資（含自營）＋投信買賣超（
                  {d.market === "otc" ? "櫃買中心三大法人" : "證交所 T86"}）・單位：張
                </p>
                {d.inst ? (
                  <>
                    <p className="kv">
                      {d.inst.streakBuy > 0 ? (
                        <>
                          法人<b>連買 {d.inst.streakBuy} 日</b>
                        </>
                      ) : d.inst.streakSell > 0 ? (
                        <>
                          法人<b>連賣 {d.inst.streakSell} 日</b>
                        </>
                      ) : (
                        "法人近一日買賣互見"
                      )}
                      ・近 {d.inst.daysUsed} 日累計{" "}
                      <b className={`num ${chgCls(d.inst.totalNetLots)}`}>
                        {d.inst.totalNetLots > 0 ? "+" : d.inst.totalNetLots < 0 ? "−" : ""}
                        {fmtInt(Math.abs(d.inst.totalNetLots))} 張
                      </b>
                    </p>
                    <table className="mini">
                      <thead>
                        <tr>
                          <th>日期</th>
                          <th className="r">法人買賣超（張）</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.inst.rows.map((r) => (
                          <tr key={r.date}>
                            <td className="num">{r.date}</td>
                            <td className={`r num ${chgCls(r.netLots)}`}>
                              {r.netLots != null
                                ? `${r.netLots > 0 ? "+" : r.netLots < 0 ? "−" : ""}${fmtInt(Math.abs(r.netLots))}`
                                : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                ) : (
                  <p style={{ fontSize: 14 }}>法人資料待更新。</p>
                )}
                <h4 className="sim-h">融資餘額</h4>
                {d.margin ? (
                  <p className="kv">
                    {d.margin.date} 融資餘額{" "}
                    <b>{fmtInt(d.margin.todayLots)} 張</b>・較前一交易日{" "}
                    <span className={`num ${chgCls(d.margin.deltaLots)}`}>
                      {d.margin.deltaLots > 0 ? "+" : d.margin.deltaLots < 0 ? "−" : ""}
                      {fmtInt(Math.abs(d.margin.deltaLots))} 張
                    </span>
                  </p>
                ) : (
                  <p style={{ fontSize: 14 }}>
                    融資資料待更新（此標的可能無融資交易或來源暫時無法取得）。
                  </p>
                )}
              </section>

              {/* ======= Events ======= */}
              <section className="card" aria-label="相關行事曆事件">
                <h3>相關事件</h3>
                <p className="sub">行事曆上與這檔股票相關的事件（除權息、法說會等）</p>
                {d.events.length === 0 ? (
                  <p style={{ fontSize: 14 }}>
                    行事曆目前沒有這檔股票的事件；有新的除權息或法說會公告時會出現在這裡。
                  </p>
                ) : (
                  <ul className="plain">
                    {d.events.map((e) => (
                      <li key={e.id}>
                        <span className="ev-date">
                          {e.date.slice(5).replace("-", "/")}
                        </span>
                        {e.title}
                        {e.timeLabel ? `・${e.timeLabel}` : ""}
                        {e.detail ? <span className="div-note">{e.detail}</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* ======= News ======= */}
              <section className="card" aria-label="近期公告">
                <h3>近期公告</h3>
                <p className="sub">公開資訊觀測站重大訊息・這檔股票的最新公告（開啟時即時抓取）</p>
                {d.news.length === 0 ? (
                  <p style={{ fontSize: 14 }}>
                    最近一期重大訊息清單中尚無這檔股票的公告。
                  </p>
                ) : (
                  <ul className="plain news">
                    {d.news.map((nItem, i) => (
                      <li key={`${nItem.date}-${nItem.time}-${i}`}>
                        {nItem.subject}
                        <span className="src">
                          {nItem.date}
                          {nItem.time
                            ? ` ${nItem.time.slice(0, 2)}:${nItem.time.slice(2, 4)}`
                            : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>

          <footer className="pagefoot">
            專注模式資料來源（台股證交所優先、Yahoo 備援，每卡標明來源）：證交所／櫃買中心公開資料（MIS
            即時行情與上下五檔、STOCK_DAY 日線、T86 法人、融資餘額、每日收盤行情；歷史五檔為本站每日收盤快照累積）、公開資訊觀測站，
            以及 Yahoo Finance 1
            分鐘線（分時走勢與前十筆成交明細的分鐘彙整——證交所公開分時只有 5 分鐘線；台股報價有延遲、非逐筆 tick），開啟時即時彙整；目標價為自行設定的研究紀錄，非投資建議。
          </footer>
        </>
      )}
    </div>
  );
}
