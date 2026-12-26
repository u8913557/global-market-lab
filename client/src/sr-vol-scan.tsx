// 支撐壓力與波動提醒 definitions for the 觀察名單 page (added
// 2026-12-11; list section + levels table removed 2026-12-11 per
// user request) — the daily support/resistance + volatility scan
// over the Taiwan watchlist stocks (getSrVolScan, computed
// server-side by scanSrVol from TWSE STOCK_DAY daily bars (Yahoo for TPEx names)) is
// surfaced per stock in the watchlist table's 標注 column (alert
// tags + nearest support / resistance prices) and in the 深入區
// page (支撐與壓力 card + K線圖 annotations), so this module now
// only publishes the kind labels + the 7 definitions / thresholds
// (the exact rules the server applies) as a collapsed disclosure
// next to the stock block. The daily 14:05 scan, its data tables
// and every other surface are unchanged. No buy/sell advice —
// the scan only states facts.

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { SCAN_KINDS } from "./scan-kinds";
import { STALE, qk } from "./query-keys";

type SrVolScan = ApiResponse<typeof api, "getSrVolScan">;
type Thresholds = SrVolScan["thresholds"];

/** Derived from the shared scan-kind table (scan-kinds.ts), the
 *  single source for every scan kind's label. The definitions below
 *  embed live thresholds, so they stay here as kindDefs(t).
 *  Exported for the watchlist table's per-stock 標注 column. */
export const KIND_LABEL: Record<string, string> = {};
for (const [kind, info] of Object.entries(SCAN_KINDS)) {
  if (info.family === "sr-vol") KIND_LABEL[kind] = info.label;
}

function kindDefs(t: Thresholds): Array<{ kind: string; def: string }> {
  return [
    {
      kind: "break_support",
      def: `支撐由近 ${t.lookback} 日波段高低點群聚算出（5 日波段點、價格相距 ${t.clusterTolPct}% 內歸同一群聚、群聚價位取中位數、至少 ${t.minTouches} 個波段點才算群聚價位）；以前一日以前的資料算出的群聚支撐為準，最新收盤跌破該支撐、且前一日收盤仍在支撐之上，列為跌破支撐（不使用當日資料回頭判定，無未來資料）。`,
    },
    {
      kind: "break_resistance",
      def: `壓力與支撐同一套群聚算法；最新收盤突破以前資料算出的群聚壓力、且前一日收盤仍在壓力之下，列為突破壓力。`,
    },
    {
      kind: "bias_extreme",
      def: `乖離＝（收盤 − 20 日均線）÷ 20 日均線；絕對值達到 ${t.biasPct}% 以上列出，正乖離是收盤在均線之上、負乖離在均線之下。`,
    },
    {
      kind: "bb_squeeze",
      def: `布林帶寬＝（上軌 − 下軌）÷ 中軌（20 日、2σ）；帶寬處於近 ${t.bbLookback} 日第 ${t.bbSqueezePctile} 百分位以下，代表帶寬在歷史低位，列為壓縮。`,
    },
    {
      kind: "bb_expand",
      def: `同上；帶寬處於近 ${t.bbLookback} 日第 ${t.bbExpandPctile} 百分位以上，代表帶寬在歷史高位，列為擴張。`,
    },
    {
      kind: "atr_surge",
      def: `${t.atrPeriod} 日 ATR（真實波幅的 Wilder 平均）達到近 ${t.atrLookback} 日 ATR 中位數的 ${t.atrRatio} 倍以上，列為波動放大；需要逐日高低價，只有收盤價的股票不列這一項。`,
    },
    {
      kind: "drawdown_60",
      def: `收盤相對近 ${t.ddWindow} 日最高點的回檔達到 ${Math.abs(t.ddPct)}% 以上（即回檔 ≤ ${t.ddPct}%）列出；只有收盤價的股票以收盤高點計算。`,
    },
  ];
}

const SR_KINDS = ["break_support", "break_resistance"];
const VOL_KINDS = [
  "bias_extreme",
  "bb_squeeze",
  "bb_expand",
  "atr_surge",
  "drawdown_60",
];

/** The 7 種定義與門檻說明 as a collapsed disclosure, rendered at
 *  the bottom of the 觀察名單 card next to the per-stock 標注
 *  column (user request 2026-12-11: the per-item alert list and
 *  the per-stock levels table below the watchlist duplicated the
 *  標注 column, so only the definitions stay, folded so they
 *  take no layout space until opened). The thresholds come from
 *  the same getSrVolScan response the 標注 column already
 *  fetches — same query key, so React Query shares one fetch. */
export function SrVolDefsDisclosure() {
  const scanQ = useQuery({
    queryKey: qk.srVolScan(),
    queryFn: () => api.getSrVolScan({}),
    staleTime: STALE.intraday,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const data = scanQ.data;
  const t = data?.thresholds;
  const defs = t ? kindDefs(t) : [];
  const defOf = (kind: string) => defs.find((d) => d.kind === kind);
  const closeOnly = (data?.stocks ?? []).filter((s) => s.basisDate && !s.ohlc);
  const noData = (data?.stocks ?? []).filter((s) => !s.basisDate);

  return (
    <details className="pattern-defs-fold">
      <summary aria-label="展開支撐壓力與波動提醒的定義與門檻說明（7 種）">
        支撐壓力與波動提醒定義與門檻說明（7 種）
      </summary>
      <p className="sub">
        每天台股收盤後（14:05）以證交所 STOCK_DAY
        官方日線（上櫃標的改用 Yahoo Finance 日線）掃描觀察名單：支撐壓力由近 120
        日波段高低點群聚算出，結果標在上方每檔（波動小標籤在標注欄、最近支撐與壓力價位在最新價右邊同一行）與下方深入區；以下為各項的判定定義與門檻，只標示事實，不提供買賣建議。
        {data?.asOf ? `目前基準日 ${data.asOf}（最新完成交易日）。` : ""}
      </p>
      {t ? (
        <>
          <div className="pattern-group">
            <h3 className="pattern-group-title">支撐壓力</h3>
            <dl className="pattern-defs">
              {SR_KINDS.map((kind) => {
                const d = defOf(kind);
                if (!d) return null;
                return (
                  <div key={kind} className="pattern-def">
                    <dt>{KIND_LABEL[kind] ?? kind}</dt>
                    <dd>{d.def}</dd>
                  </div>
                );
              })}
            </dl>
          </div>
          <div className="pattern-group">
            <h3 className="pattern-group-title">波動提醒</h3>
            <dl className="pattern-defs">
              {VOL_KINDS.map((kind) => {
                const d = defOf(kind);
                if (!d) return null;
                return (
                  <div key={kind} className="pattern-def">
                    <dt>{KIND_LABEL[kind] ?? kind}</dt>
                    <dd>{d.def}</dd>
                  </div>
                );
              })}
            </dl>
          </div>
          {closeOnly.length > 0 ? (
            <p className="sub">
              {closeOnly.map((s) => `${s.symbol} ${s.name}`).join("、")}
              的日線來源只有收盤價（無逐日開高低）：支撐壓力以收盤波段點群聚、回檔以收盤高點計算，其餘收盤可算的項目照常掃描；只有
              ATR 波動放大需要逐日高低價，這幾檔不列該項，不補造開高低資料。
            </p>
          ) : null}
          {noData.length > 0 ? (
            <p className="sub">
              {noData.map((s) => `${s.symbol} ${s.name}`).join("、")}
              本次掃描資料不足，未標出任何項目，也沒有支撐壓力價位。
            </p>
          ) : null}
        </>
      ) : (
        <p className="sub">
          {scanQ.isError
            ? "定義與門檻暫時無法取得，稍後再試。"
            : "定義與門檻載入中…"}
        </p>
      )}
    </details>
  );
}
