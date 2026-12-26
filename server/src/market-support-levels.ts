import { z } from "./runtime";

// ---------------------------------------------------------------------------
// 支撐壓力與波動提醒 (support / resistance + volatility scan,
// added 2026-12-11) — scanSrVol (engine.ts) over the SAME watchlist
// Taiwan watchlist pool and the SAME Yahoo 1-year daily bars as
// the pattern scan (fetchTwYearBars + completedTwBars). Two fact
// families per stock: clustered swing-level breaks (levels from
// the bars before the latest session, no look-ahead) and the
// latest session's volatility facts against their published
// thresholds (SR_VOL_THRESHOLDS). Per-stock nearest support /
// resistance levels ride along in the same response — the 深入區
// page computes its own copy from its own bars (see
// loadFocusDetail), the watchlist section reads them here.
// Close-only series skip only the ATR fact. Results are cached
// 10 minutes; hits are stored in sr_vol_signals keyed by
// (basis_date, symbol, kind, signal_date) — the daily writer is
// updateSrVolScan on the 14:05 Asia/Taipei run, and the read path
// stores best-effort exactly like the pattern scan.
// ---------------------------------------------------------------------------

export const srLevelOut = z.object({
  price: z.number(),
  touches: z.number(),
  lastDate: z.string(),
  distancePct: z.number(),
});
