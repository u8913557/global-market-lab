// Single source for the daily scans' kind metadata (refactor #16):
// the 17 pattern / divergence / volume kinds and the 7 support-
// resistance / volatility kinds previously each restated their
// Chinese labels in pattern-scan.tsx, sr-vol-scan.tsx and
// tech-chart.tsx. Every kind now has exactly one entry here:
//
//   label  — the full Chinese label shown in the watchlist 標注
//            column, the definition disclosures and the chart legend.
//   def    — pattern kinds only: the static definition wording,
//            mirroring the server rules in engine.ts scanPatterns.
//            The sr-vol definitions embed live thresholds, so they
//            stay as the kindDefs(t) template in sr-vol-scan.tsx.
//   code   — the short on-chart code (多吞／空吞／十字…) the K線圖
//            marker pill shows and its legend explains.
//   side   — which side of the candle the chart marker sits on.
//   family — which scan emits the kind ("pattern" = the 17
//            pattern/divergence/volume kinds, "sr-vol" = the 7
//            support-resistance/volatility kinds). Display grouping
//            (KIND_CATEGORY, ANNO_GROUP_COLOR, ANNO_TOGGLES) stays in
//            the consuming modules.
//
// Consumers derive their existing shapes from this table
// (KIND_INFO / KIND_LABEL / ANNO_META), so nothing displayed changes.

export type ScanKindFamily = "pattern" | "sr-vol";

export type ScanKindInfo = {
  label: string;
  def?: string;
  code?: string;
  side?: "above" | "below";
  family: ScanKindFamily;
};

export const SCAN_KINDS: Record<string, ScanKindInfo> = {
  // --- Pattern / divergence / volume scan (17 kinds) ---
  bullish_engulfing: {
    label: "多頭吞噬",
    def: "前一日收黑、當日收紅，且當日陽線實體（開盤到收盤）完全包覆前日陰線實體。",
    code: "多吞",
    side: "below",
    family: "pattern",
  },
  bearish_engulfing: {
    label: "空頭吞噬",
    def: "前一日收紅、當日收黑，且當日陰線實體完全包覆前日陽線實體。",
    code: "空吞",
    side: "above",
    family: "pattern",
  },
  doji: {
    label: "十字線",
    def: "開盤價與收盤價幾乎相同，實體長度不超過當日高低振幅的 10%。",
    code: "十字",
    side: "above",
    family: "pattern",
  },
  hammer: {
    label: "錘子線",
    def: "下影線至少為實體的 2 倍、上影線不長於實體，且此前 10 個交易日收盤走低，出現在相對低檔的長下影線。",
    code: "錘子",
    side: "below",
    family: "pattern",
  },
  hanging_man: {
    label: "上吊線",
    def: "與錘子線同形（下影線至少為實體 2 倍、上影線短），但此前 10 個交易日收盤走高，出現在相對高檔。",
    code: "上吊",
    side: "above",
    family: "pattern",
  },
  double_bottom: {
    label: "雙底",
    def: "兩個相隔至少 10 個交易日的波段低點相差不超過 3%，其間反彈高點高出低點至少 5%。",
    code: "雙底",
    side: "below",
    family: "pattern",
  },
  head_shoulders_top: {
    label: "頭肩頂",
    def: "三個波段高點中間最高（頭部至少高出兩肩 2%）、左右兩肩相差不超過 5%，且其後收盤跌破兩肩之間低點連成的頸線。",
    code: "頭肩頂",
    side: "above",
    family: "pattern",
  },
  head_shoulders_bottom: {
    label: "頭肩底",
    def: "三個波段低點中間最低（頭部至少低於兩肩 2%）、左右兩肩相差不超過 5%，且其後收盤突破兩肩之間高點連成的頸線。",
    code: "頭肩底",
    side: "below",
    family: "pattern",
  },
  gap_up: {
    label: "向上跳空缺口",
    def: "當日最低價高於前日最高價，兩日價格區間完全不重疊，且當日未回補。",
    code: "缺口↑",
    side: "above",
    family: "pattern",
  },
  gap_down: {
    label: "向下跳空缺口",
    def: "當日最高價低於前日最低價，兩日價格區間完全不重疊，且當日未回補。",
    code: "缺口↓",
    side: "below",
    family: "pattern",
  },
  rsi_bullish_divergence: {
    label: "RSI 底背離",
    def: "相隔 10–20 個交易日的兩個波段低點，價格再創新低，但 RSI(14) 的低點反而墊高、未創新低。",
    code: "R底背離",
    side: "below",
    family: "pattern",
  },
  rsi_bearish_divergence: {
    label: "RSI 頂背離",
    def: "相隔 10–20 個交易日的兩個波段高點，價格再創新高，但 RSI(14) 的高點反而降低、未創新高。",
    code: "R頂背離",
    side: "above",
    family: "pattern",
  },
  macd_bullish_divergence: {
    label: "MACD 底背離",
    def: "相隔 10–20 個交易日的兩個波段低點，價格再創新低，但 MACD DIF 的低點反而墊高、未創新低。",
    code: "M底背離",
    side: "below",
    family: "pattern",
  },
  macd_bearish_divergence: {
    label: "MACD 頂背離",
    def: "相隔 10–20 個交易日的兩個波段高點，價格再創新高，但 MACD DIF 的高點反而降低、未創新高。",
    code: "M頂背離",
    side: "above",
    family: "pattern",
  },
  volume_surge: {
    label: "爆量",
    def: "當日成交量達到此前 20 個交易日平均量的 2 倍以上。",
    code: "爆量",
    side: "above",
    family: "pattern",
  },
  up_shrink: {
    label: "價漲量縮",
    def: "收盤價上漲，但當日成交量低於此前 20 個交易日平均量。",
    code: "漲縮",
    side: "above",
    family: "pattern",
  },
  down_expand: {
    label: "價跌量增",
    def: "收盤價下跌，且當日成交量高於此前 20 個交易日平均量。",
    code: "跌增",
    side: "below",
    family: "pattern",
  },
  // --- Support/resistance + volatility scan (7 kinds; definitions
  // embed live thresholds and stay in sr-vol-scan.tsx kindDefs(t)) ---
  break_support: {
    label: "跌破支撐",
    code: "跌破支撐",
    side: "below",
    family: "sr-vol",
  },
  break_resistance: {
    label: "突破壓力",
    code: "突破壓力",
    side: "above",
    family: "sr-vol",
  },
  bias_extreme: {
    label: "乖離過大",
    code: "乖離",
    side: "above",
    family: "sr-vol",
  },
  bb_squeeze: {
    label: "布林帶寬壓縮",
    code: "壓縮",
    side: "above",
    family: "sr-vol",
  },
  bb_expand: {
    label: "布林帶寬擴張",
    code: "擴張",
    side: "above",
    family: "sr-vol",
  },
  atr_surge: {
    label: "波動放大（ATR）",
    code: "ATR放大",
    side: "above",
    family: "sr-vol",
  },
  drawdown_60: {
    label: "自高點回檔",
    code: "回檔",
    side: "below",
    family: "sr-vol",
  },
};
