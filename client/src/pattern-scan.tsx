// 型態與背離 section on the 觀察名單 page (added 2026-12-11) —
// the daily pattern / divergence / volume scan over the 32 Taiwan
// watchlist stocks (getPatternScan, computed server-side by
// scanPatterns from Yahoo Finance daily bars). Every item is a
// fact: stock, kind, occurrence date and a one-line note with the
// qualifying numbers; clicking an item opens that stock on the
// 專注 page, whose K線圖 is the chart cross-reference. No buy/sell
// advice anywhere in this section — the definitions below are the
// exact rules the server applies.

import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { InfoTip } from "./shared";

type PatternScan = ApiResponse<typeof api, "getPatternScan">;
type PatternSignal = PatternScan["signals"][number];
type PatternCategory = PatternSignal["category"];

const CATEGORY_LABEL: Record<PatternCategory, string> = {
  pattern: "K 線型態",
  divergence: "背離",
  volume: "量價異常",
};

const CATEGORY_ORDER: PatternCategory[] = ["pattern", "divergence", "volume"];

/** Label + the definition the page publishes for each kind — the
 *  wording mirrors the server rules in engine.ts scanPatterns.
 *  Exported for the watchlist table's per-stock scan column. */
export const KIND_INFO: Record<string, { label: string; def: string }> = {
  bullish_engulfing: {
    label: "多頭吞噬",
    def: "前一日收黑、當日收紅，且當日陽線實體（開盤到收盤）完全包覆前日陰線實體。",
  },
  bearish_engulfing: {
    label: "空頭吞噬",
    def: "前一日收紅、當日收黑，且當日陰線實體完全包覆前日陽線實體。",
  },
  doji: {
    label: "十字線",
    def: "開盤價與收盤價幾乎相同，實體長度不超過當日高低振幅的 10%。",
  },
  hammer: {
    label: "錘子線",
    def: "下影線至少為實體的 2 倍、上影線不長於實體，且此前 10 個交易日收盤走低，出現在相對低檔的長下影線。",
  },
  hanging_man: {
    label: "上吊線",
    def: "與錘子線同形（下影線至少為實體 2 倍、上影線短），但此前 10 個交易日收盤走高，出現在相對高檔。",
  },
  double_bottom: {
    label: "雙底",
    def: "兩個相隔至少 10 個交易日的波段低點相差不超過 3%，其間反彈高點高出低點至少 5%。",
  },
  head_shoulders_top: {
    label: "頭肩頂",
    def: "三個波段高點中間最高（頭部至少高出兩肩 2%）、左右兩肩相差不超過 5%，且其後收盤跌破兩肩之間低點連成的頸線。",
  },
  head_shoulders_bottom: {
    label: "頭肩底",
    def: "三個波段低點中間最低（頭部至少低於兩肩 2%）、左右兩肩相差不超過 5%，且其後收盤突破兩肩之間高點連成的頸線。",
  },
  gap_up: {
    label: "向上跳空缺口",
    def: "當日最低價高於前日最高價，兩日價格區間完全不重疊，且當日未回補。",
  },
  gap_down: {
    label: "向下跳空缺口",
    def: "當日最高價低於前日最低價，兩日價格區間完全不重疊，且當日未回補。",
  },
  rsi_bullish_divergence: {
    label: "RSI 底背離",
    def: "相隔 10–20 個交易日的兩個波段低點，價格再創新低，但 RSI(14) 的低點反而墊高、未創新低。",
  },
  rsi_bearish_divergence: {
    label: "RSI 頂背離",
    def: "相隔 10–20 個交易日的兩個波段高點，價格再創新高，但 RSI(14) 的高點反而降低、未創新高。",
  },
  macd_bullish_divergence: {
    label: "MACD 底背離",
    def: "相隔 10–20 個交易日的兩個波段低點，價格再創新低，但 MACD DIF 的低點反而墊高、未創新低。",
  },
  macd_bearish_divergence: {
    label: "MACD 頂背離",
    def: "相隔 10–20 個交易日的兩個波段高點，價格再創新高，但 MACD DIF 的高點反而降低、未創新高。",
  },
  volume_surge: {
    label: "爆量",
    def: "當日成交量達到此前 20 個交易日平均量的 2 倍以上。",
  },
  up_shrink: {
    label: "價漲量縮",
    def: "收盤價上漲，但當日成交量低於此前 20 個交易日平均量。",
  },
  down_expand: {
    label: "價跌量增",
    def: "收盤價下跌，且當日成交量高於此前 20 個交易日平均量。",
  },
};

const KIND_ORDER = Object.keys(KIND_INFO);

function fmtDate(iso: string): string {
  return iso.slice(5).replace("-", "/");
}

export function PatternScanSection({
  onGoFocus,
}: {
  onGoFocus: (code: string) => void;
}) {
  const scanQ = useQuery({
    queryKey: ["patternScan"],
    queryFn: () => api.getPatternScan({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const data = scanQ.data;
  const loading = scanQ.isLoading && data == null;

  const grouped = useMemo(() => {
    const map = new Map<PatternCategory, PatternSignal[]>();
    for (const cat of CATEGORY_ORDER) map.set(cat, []);
    for (const s of data?.signals ?? []) map.get(s.category)?.push(s);
    return map;
  }, [data]);

  // Stocks whose feed carries no real intraday range: the scan
  // only ran the close-provable families for them (disclosed, not
  // hidden) — plus stocks with no usable data at all this scan.
  const closeOnly = (data?.scopes ?? []).filter((s) => s.basisDate && !s.ohlc);
  const noData = (data?.scopes ?? []).filter((s) => !s.basisDate);
  const total = data?.signals.length ?? 0;

  return (
    <section className="card" aria-label="型態與背離">
      <h2>
        型態與背離{" "}
        <span className="mode-badge real">每日收盤後掃描・32 檔</span>
        <InfoTip text="每天台股收盤後（14:05）以 Yahoo Finance 日線（開高低收與成交量）掃描觀察名單 32 檔，標出符合公開定義的 K 線型態、價格與 RSI／MACD 的背離、量價異常；頁面開啟時也會即時試算同一次掃描。K 線型態與缺口看最近 10 個交易日、量價異常看最近 5 個交易日、雙底與頭肩看最近 20 個交易日內的完成點、背離的兩個波段點相隔 10–20 個交易日；同一檔同一種只列最近一次。點任一項前往專注頁看該檔 K 線圖對照。本區只標示事實，不提供買賣建議。" />
      </h2>
      <p className="sub">
        {data?.asOf
          ? `基準日 ${data.asOf}（最新完成交易日）・共標出 ${total} 項。只標示事實，不提供買賣建議；各項的判定定義見本區下方。`
          : loading
            ? "掃描載入中…"
            : "掃描資料暫時無法取得，稍後再試。"}
      </p>

      {loading ? (
        <p className="sub">掃描載入中…</p>
      ) : data && data.ok ? (
        <>
          {CATEGORY_ORDER.map((cat) => {
            const items = grouped.get(cat) ?? [];
            return (
              <div key={cat} className="pattern-group">
                <h3 className="pattern-group-title">
                  {CATEGORY_LABEL[cat]}
                  <span className="pattern-count">{items.length} 項</span>
                </h3>
                {items.length === 0 ? (
                  <p className="sub">
                    最近掃描期間內未標出符合定義的{CATEGORY_LABEL[cat]}。
                  </p>
                ) : (
                  <div className="pattern-list">
                    {items.map((s) => {
                      const info = KIND_INFO[s.kind];
                      return (
                        <button
                          key={`${s.symbol}-${s.kind}-${s.date}`}
                          type="button"
                          className="pattern-item"
                          aria-label={`${s.symbol} ${s.name}・${info?.label ?? s.kind}・在專注頁看 K 線圖`}
                          onClick={() => onGoFocus(s.symbol)}
                        >
                          <span className="pattern-head">
                            <span className="num pattern-code">
                              {s.symbol}　{s.name}
                            </span>
                            <span className="tag mid">
                              {info?.label ?? s.kind}
                            </span>
                            <span className="num pattern-date">
                              {fmtDate(s.date)}
                            </span>
                          </span>
                          <span className="pattern-note">{s.note}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {closeOnly.length > 0 ? (
            <p className="sub">
              {closeOnly.map((s) => `${s.symbol} ${s.name}`).join("、")}
              的日線來源只有收盤價（無逐日開高低），只掃描收盤價能判定的項目（雙底、頭肩、背離、量價異常），不補造開高低資料。
            </p>
          ) : null}
          {noData.length > 0 ? (
            <p className="sub">
              {noData.map((s) => `${s.symbol} ${s.name}`).join("、")}
              本次掃描資料不足，未標出任何項目。
            </p>
          ) : null}
        </>
      ) : null}

      <div className="pattern-group">
        <h3 className="pattern-group-title">定義說明</h3>
        <dl className="pattern-defs">
          {KIND_ORDER.map((kind) => {
            const info = KIND_INFO[kind];
            if (!info) return null;
            return (
              <div key={kind} className="pattern-def">
                <dt>{info.label}</dt>
                <dd>{info.def}</dd>
              </div>
            );
          })}
        </dl>
      </div>
    </section>
  );
}
