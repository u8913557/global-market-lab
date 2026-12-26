// Backtest actions, split by tool along the same boundaries as the
// Space routes (strategy / grid / walkforward / comparison /
// archive-orders). This file only merges the five modules; action
// names, schemas and handlers are unchanged.
import type { ActionsModule } from "./runtime";
import { routesBacktestStrategy } from "./routes-backtest-strategy";
import { routesBacktestGrid } from "./routes-backtest-grid";
import { routesBacktestWalkforward } from "./routes-backtest-walkforward";
import { routesBacktestComparison } from "./routes-backtest-comparison";
import { routesBacktestArchiveOrders } from "./routes-backtest-archive-orders";

export const routesBacktest = {
  ...routesBacktestStrategy,
  ...routesBacktestGrid,
  ...routesBacktestWalkforward,
  ...routesBacktestComparison,
  ...routesBacktestArchiveOrders,
} satisfies ActionsModule;
