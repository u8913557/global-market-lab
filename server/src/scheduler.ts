import { Cron } from "croner";
import type { Actions } from "./actions";

type Job = [name: keyof typeof Actions, args: object];
type Invoke = (name: Job[0], args: Job[1]) => Promise<Response>;

export function startScheduler(invoke: Invoke) {
  function schedule(expression: string, jobs: Job[]) {
    new Cron(expression, { timezone: "Asia/Taipei", protect: true }, async () => {
      for (const [name, args] of jobs) {
        try {
          const response = await invoke(name, args);
          if (!response.ok) console.error("Scheduled action failed:", name, response.status);
          await response.body?.cancel();
        } catch (error) {
          console.error("Scheduled action failed:", name, error instanceof Error ? error.name : "UnknownError");
        }
      }
    });
  }

  schedule("*/5 9-13 * * 1-5", [["refreshQuote", {}]]);
  schedule("5 9 * * 1-5", [["runSimCheckpoint", { checkpoint: "09:05" }]]);
  schedule("10 12 * * 1-5", [["runSimCheckpoint", { checkpoint: "12:10" }]]);
  schedule("20 13 * * 1-5", [["runSimCheckpoint", { checkpoint: "13:20" }]]);
  schedule("10 14 * * 1-5", [["warmMarketData", {}]]);
  schedule("30 7 * * 1-5", [
    ["lockPrediction", { kind: "final" }],
    ["lockMethodPredictions", { kind: "final" }],
  ]);
  schedule("45 7 * * 1-5", [["generateDailyReport", {}]]);
  schedule("30 21 * * 1-5", [
    ["lockPrediction", { kind: "preliminary" }],
    ["lockMethodPredictions", { kind: "preliminary" }],
  ]);
  schedule("35 21 * * 5", [["lockWeeklyPrediction", {}]]);
  schedule("0 23 * * 5", [["runParamOptimization", {}]]);
  // Daily 燈號 history writer (Phase 1): after the US close, ~05:45
  // Asia/Taipei — computes each US ticker's light from completed
  // sessions and stores one signal_lights row per ticker per day.
  schedule("45 5 * * *", [["updateSignalLights", {}]]);
  // Daily 台股燈號 history writer (Phase 3): after the Taiwan
  // close, 14:05 Asia/Taipei — computes each watchlist stock's
  // light from completed Taiwan sessions and stores one
  // signal_lights row per stock per day (market TW).
  schedule("5 14 * * *", [["updateTwSignalLights", {}]]);
  // Daily 型態與背離掃描 history writer: same 14:05 Asia/Taipei
  // post-close slot as the Taiwan signal lights — recomputes
  // scanPatterns for the 32 watchlist stocks and stores one
  // pattern_signals row per detected hit.
  schedule("5 14 * * *", [["updatePatternScan", {}]]);
  // Daily 支撐壓力與波動提醒 history writer: same 14:05
  // Asia/Taipei post-close slot — recomputes scanSrVol for the
  // 32 watchlist stocks and stores one sr_vol_signals row per
  // detected fact.
  schedule("5 14 * * *", [["updateSrVolScan", {}]]);
  // Daily closing five-level order-book snapshots: weekday 13:40
  // Asia/Taipei, right after the close — stores one
  // order_book_snapshots row per watchlist stock (one MIS
  // request for the whole watchlist). Safe any time: books that
  // are not final yet are skipped, stored sessions never
  // rewritten.
  schedule("40 13 * * 1-5", [["snapshotOrderBooks", {}]]);
  // 證交所歷史回補 (twse-history-backfill): every 15 minutes —
  // one throttled backfill step (watchlist STOCK_DAY months first,
  // then whole-market valuation / margin / daily-bar dates walking
  // backwards to 2023-01-01) into the twse_* tables; stored
  // sessions are never refetched, holidays advance the cursor.
  schedule("*/15 * * * *", [["backfillTwseHistory", {}]]);
  // ETF 成分股每月更新 (etf-constituents-monthly-update): on the
  // 2nd of each month, after the morning report — refreshes each
  // held ETF's constituent snapshot from its issuer's official
  // site (CMoney fallback for 00878 / 00687B / 00918 only).
  schedule("30 8 2 * *", [["refreshEtfConstituents", {}]]);
  // Batched background refresh (data-batch-*): quotes every
  // 30 minutes (off-hours runs are no-ops via local reuse),
  // closing on weekday afternoons, boards later in the
  // afternoon once the T86 / margin publications are out, and
  // international indices each morning.
  schedule("*/30 * * * *", [["refreshDataBatch", { batch: "quotes" }]]);
  schedule("20 14 * * 1-5", [["refreshDataBatch", { batch: "closing" }]]);
  schedule("10 15 * * 1-5", [["refreshDataBatch", { batch: "boards" }]]);
  schedule("5 6 * * *", [["refreshDataBatch", { batch: "intl" }]]);
}
