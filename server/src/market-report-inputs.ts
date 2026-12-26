import { heldCodes } from "./services/universe";
import { type FuturesLeg, type HoldingsNewsItem } from "./shared-focus-market";
import { loadMopsAnnouncements } from "./market-announcements";
import { round2 } from "./shared-market-runtime";
import { loadSharedMarketSnapshot, type SharedFuturesLeg } from "./market-market-snapshot";

export async function fetchHoldingsNewsItems(ctx: import("./runtime").Ctx): Promise<HoldingsNewsItem[]> {
  // Stored MOPS announcements (see ensureMopsAnnouncements); the
  // caller slices to the newest 10 for the report.
  const codes = [...heldCodes(ctx)];
  if (!codes.length) return [];
  const rows = await loadMopsAnnouncements(codes, {
    limit: 60,
  });
  return rows.map((r) => ({
    date: r.date,
    time: r.time,
    code: r.code,
    name: r.name,
    subject: r.subject,
  }));
}

// One TAIFEX daily-report fetch -> the front-month leg of a contract
// (highest day-session volume, spread months excluded): day last /
// settlement and the 盤後 (night) last vs the PREVIOUS trading
// day's settlement (the 盤後 row's own Change / % pairing — the
// same-report day settlement is a different session's base and
// mispaired the change until the 2026-12-16 fix). For TX the
// night leg additionally prefers the live quote via the shared
// resolution layer (Yahoo Taiwan WTX& primary since 2026-12-22,
// TAIFEX MIS backup), so a morning/evening read gets the newest
// night session instead of the report's lagging row; a stale TX
// night (newer session exists, no live source has it) reports
// nightLast/nightPct null rather than an old quote. CDF has no
// verified live-quote mapping here and stays report-based with
// the corrected pairing.
export async function fetchTaifexFutures(): Promise<{
  tx: FuturesLeg | null;
  tsmc: FuturesLeg | null;
}> {
  // 日報/AI view of the one shared market snapshot — the same TX/CDF
  // legs 作戰室/方法1/開盤前預估 read. A stale night keeps its value
  // with nightStale + the reason (display parity with 作戰室）;
  // scoring consumers gate on nightUsable.
  const market = await loadSharedMarketSnapshot();
  const leg = (shared: SharedFuturesLeg): FuturesLeg | null => {
    if (!shared.day && !shared.night) return null;
    const night = shared.night;
    return {
      month: night?.month || shared.month,
      dayLast: shared.day?.last ?? null,
      // 對照結算： the settlement the night change pairs against
      // (previous trading day's day settlement) when a night leg
      // exists, else the report day settlement.
      daySettle:
        shared.contract === "TX"
          ? (night?.base ?? shared.day?.settle ?? shared.day?.last ?? null)
          : (shared.day?.settle ?? shared.day?.last ?? null),
      nightLast: night?.last ?? null,
      nightPct:
        night?.changePct != null ? round2(night.changePct) : null,
      nightSource: night?.source ?? null,
      nightLabel: night?.label ?? null,
      nightQuoteTime: night?.quoteTime ?? null,
      nightNote: shared.nightNote,
      nightStale: night?.stale ?? false,
      nightUsable: shared.nightUsable,
      nightEndDate: night?.endDate ?? null,
      snapshotAt: market.snapshotAt,
    };
  };
  return { tx: leg(market.tx), tsmc: leg(market.tsmc) };
}

export function dirText(direction: string): string {
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
}
