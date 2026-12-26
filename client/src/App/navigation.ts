import type { PageKey } from "../data";
export const sections: { key: PageKey; label: string; items: PageKey[] }[] = [
  { key: "today", label: "今日", items: ["today", "calendar", "report"] },
  { key: "holdings", label: "資產", items: ["holdings", "watchlist"] },
  { key: "market", label: "市場", items: ["market"] },
  { key: "scores", label: "研究", items: ["scores", "ai", "warroom"] },
  { key: "sim", label: "策略", items: ["sim", "backtest"] },
];
