// 型態與背離 definitions for the 觀察名單 page (added 2026-12-11;
// list section removed 2026-12-11 per user request) — the daily
// pattern / divergence / volume scan over the Taiwan watchlist
// stocks (getPatternScan, computed server-side by scanPatterns
// from TWSE STOCK_DAY daily bars (Yahoo for TPEx names)) is surfaced per stock in the
// watchlist table's 標注 column and on the 深入區 K線圖, so
// this module now only publishes the kind labels + definitions
// (the exact rules the server applies) and a collapsed disclosure
// that shows them next to the stock block. No buy/sell advice —
// the scan only states facts.

type PatternCategory = "pattern" | "divergence" | "volume";

const CATEGORY_LABEL: Record<PatternCategory, string> = {
  pattern: "K 線型態",
  divergence: "背離",
  volume: "量價異常",
};

const CATEGORY_ORDER: PatternCategory[] = ["pattern", "divergence", "volume"];

/** Label + the definition the page publishes for each kind — the
 *  wording mirrors the server rules in engine.ts scanPatterns.
 *  Exported for the watchlist table's per-stock 標注 column. */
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

/** Which of the three scan families each kind belongs to — used
 *  only to group the definitions in the disclosure below. */
const KIND_CATEGORY: Record<string, PatternCategory> = {
  bullish_engulfing: "pattern",
  bearish_engulfing: "pattern",
  doji: "pattern",
  hammer: "pattern",
  hanging_man: "pattern",
  double_bottom: "pattern",
  head_shoulders_top: "pattern",
  head_shoulders_bottom: "pattern",
  gap_up: "pattern",
  gap_down: "pattern",
  rsi_bullish_divergence: "divergence",
  rsi_bearish_divergence: "divergence",
  macd_bullish_divergence: "divergence",
  macd_bearish_divergence: "divergence",
  volume_surge: "volume",
  up_shrink: "volume",
  down_expand: "volume",
};

/** The 17 種定義說明 as a collapsed disclosure, rendered at the
 *  bottom of the 觀察名單 card next to the per-stock 標注 column
 *  (user request 2026-12-11: the per-item list below the watchlist
 *  duplicated the 標注 column, so only the definitions stay, and
 *  collapsed so they take no layout space until opened). */
export function PatternDefsDisclosure() {
  return (
    <details className="pattern-defs-fold">
      <summary aria-label="展開型態、背離與量價異常的定義說明（17 種）">
        型態、背離與量價異常定義說明（{KIND_ORDER.length} 種）
      </summary>
      <p className="sub">
        每天台股收盤後（14:05）以證交所 STOCK_DAY
        官方日線（開高低收與成交量；上櫃標的無公開個股 OHLC
        來源，改用 Yahoo Finance 日線）掃描觀察名單
        檔，結果標在上方每檔的標注欄與下方深入區 K
        線圖上；以下為各項的判定定義，只標示事實，不提供買賣建議。
      </p>
      {CATEGORY_ORDER.map((cat) => (
        <div key={cat} className="pattern-group">
          <h3 className="pattern-group-title">{CATEGORY_LABEL[cat]}</h3>
          <dl className="pattern-defs">
            {KIND_ORDER.filter((kind) => KIND_CATEGORY[kind] === cat).map(
              (kind) => {
                const info = KIND_INFO[kind];
                if (!info) return null;
                return (
                  <div key={kind} className="pattern-def">
                    <dt>{info.label}</dt>
                    <dd>{info.def}</dd>
                  </div>
                );
              },
            )}
          </dl>
        </div>
      ))}
    </details>
  );
}
