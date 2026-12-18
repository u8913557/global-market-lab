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

import { SCAN_KINDS } from "./scan-kinds";

type PatternCategory = "pattern" | "divergence" | "volume";

const CATEGORY_LABEL: Record<PatternCategory, string> = {
  pattern: "K 線型態",
  divergence: "背離",
  volume: "量價異常",
};

const CATEGORY_ORDER: PatternCategory[] = ["pattern", "divergence", "volume"];

/** Label + the definition the page publishes for each kind — the
 *  wording mirrors the server rules in engine.ts scanPatterns.
 *  Derived from the shared scan-kind table (scan-kinds.ts), the
 *  single source for every scan kind's label / def / chart code.
 *  Exported for the watchlist table's per-stock 標注 column. */
export const KIND_INFO: Record<string, { label: string; def: string }> = {};
for (const [kind, info] of Object.entries(SCAN_KINDS)) {
  if (info.family === "pattern" && info.def) {
    KIND_INFO[kind] = { label: info.label, def: info.def };
  }
}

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
