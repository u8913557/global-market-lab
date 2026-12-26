// Self-hosted: base holdings are empty by default; personal data is
// supplied at runtime via personal-sync, never committed.

export const REAL_HOLDINGS: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export const REAL_HOLDINGS_2: Record<
  string,
  { shares: number; avgCost: number }
> = {};

export { BROKER_ACCOUNTS } from "./account-labels";

export const REAL_TOTAL_COST_2 = 0;

export const REAL_TOTAL_COST = 0;

// Logic lives in real-holdings-logic.ts; re-exported for existing
// importers. New code should import logic from there directly.
export {
  adjustPosition,
  applyTrade,
  type HoldingTrade,
  type PositionCostState,
} from "./real-holdings-logic";
