import {
  type Ctx,
} from "./runtime";
import {
  withStore,
} from "./action-context";
import {
  SIM_WRITE_ACTIONS,
  withSimulationWrite,
} from "./market-runtime";
import {
  routesMarket,
} from "./routes-market";
import {
  routesSignals,
} from "./routes-signals";
import {
  routesBoards,
} from "./routes-boards";
import {
  routesMantra,
} from "./routes-mantra";
import {
  routesForecast,
} from "./routes-forecast";
import {
  routesFocus,
} from "./routes-focus";
import {
  routesHistory,
} from "./routes-history";
import {
  routesReports,
} from "./routes-reports";
import {
  routesBacktest,
} from "./routes-backtest";
import {
  routesPortfolio,
} from "./routes-portfolio";
import {
  routesSimulation,
} from "./routes-simulation";
import {
  routesAlerts,
} from "./routes-alerts";
import {
  routesAnalysis,
} from "./routes-analysis";

const RawActions = {
  ...routesMarket,
  ...routesSignals,
  ...routesBoards,
  ...routesMantra,
  ...routesForecast,
  ...routesFocus,
  ...routesHistory,
  ...routesReports,
  ...routesBacktest,
  ...routesPortfolio,
  ...routesSimulation,
  ...routesAlerts,
  ...routesAnalysis,
};


// Wrap every action handler once so deep market-data fetch helpers
// can reach the DB through storeCtx() (see the durable download
// layer above). Schemas, descriptions and the exported type are
// preserved exactly; only the handler gains the ambient ctx.
function wrapActionsWithStoreCtx<T extends Record<string, unknown>>(
  raw: T,
): T {
  const wrapped: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(raw)) {
    const d = def as {
      handler: (ctx: Ctx, args: unknown) => Promise<unknown>;
    };
    wrapped[name] = {
      ...(def as Record<string, unknown>),
      handler: async (ctx: Ctx, args: unknown) => {
        const run = () => withStore(ctx, () => d.handler(ctx,args));
        // Self-hosted: simulation writers serialize (see
        // withSimulationWrite); every other action runs as before.
        return SIM_WRITE_ACTIONS.has(name) ? withSimulationWrite(run) : run();
      },
    };
  }
  return wrapped as T;
}

export const Actions = wrapActionsWithStoreCtx(RawActions);
