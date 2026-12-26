// Single source of truth for the eight prediction methods'
// metadata (ported from the self-hosted build, d803d38 + the
// weekly-report row from 57f10e7). Shared metadata only —
// individual strategies retain their own trading rules. This
// module is pure (no server runtime imports) so the client can
// import labels/order from here too.
export const strategies = [
  { key: "gp", number: 1, name: "大盤預測模型", window: "daily", ai: false, inputs: "index,flow,futures,international", simulation: "gp_model", backtest: "gp_model" },
  { key: "mantra", number: 2, name: "口訣預測", window: "intraday", ai: false, inputs: "intraday", simulation: "mantra", backtest: "mantra" },
  { key: "tech", number: 3, name: "技術指標投票", window: "daily", ai: false, inputs: "index,international", simulation: null, backtest: "tech" },
  { key: "arima", number: 4, name: "ARIMAX 統計基準", window: "daily", ai: false, inputs: "index,international", simulation: null, backtest: "arima" },
  { key: "lstm", number: 5, name: "LSTM 深度學習", window: "daily", ai: true, inputs: "index,flow,futures,international", simulation: null, backtest: null },
  { key: "weekly", number: 6, name: "週期望值預測", window: "weekly", ai: false, inputs: "index", simulation: "weekly", backtest: "weekly" },
  { key: "hht", number: 7, name: "HHT 週期預測", window: "daily", ai: false, inputs: "index", simulation: "hht", backtest: "hht" },
  { key: "bbands", number: 8, name: "布林帶均值回歸", window: "daily", ai: false, inputs: "index", simulation: "bbands", backtest: "bbands" },
] as const;

export type MethodKey = (typeof strategies)[number]["key"];

export const METHOD_KEYS = strategies.map((m) => m.key);

export const labels = Object.fromEntries(
  strategies.map((m) => [m.key, `方法 ${m.number}・${m.name}`]),
) as Record<MethodKey, string>;

/** Methods that lock a daily forecast (gp + the comparison set). */
export const daily = strategies.filter((m) => m.window === "daily");

/** Daily comparison methods locked by lockMethodPredictions. */
export const comparison = daily.filter((m) => m.key !== "gp");

export function scheduledMethods(ai: boolean) {
  return comparison.filter((m) => ai || !m.ai).map((m) => m.key);
}

/** Daily-report row for the weekly method: expected weekly
 *  change only, never a daily probability. */
export function weeklyReport(
  rows: { windowDays: number; expectedPct: number }[],
) {
  return {
    method: "weekly",
    label: labels.weekly,
    probability: null,
    direction: "",
    status: rows.length ? "本週鎖定" : "本週待更新",
    basis: rows
      .map((r) => `${r.windowDays} 日期望週漲跌 ${r.expectedPct.toFixed(2)}%`)
      .join("、"),
  };
}
