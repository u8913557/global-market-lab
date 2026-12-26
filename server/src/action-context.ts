import { AsyncLocalStorage } from "node:async_hooks";
import type { Ctx } from "./runtime";

const storage = new AsyncLocalStorage<Ctx>();
export function withStore<T>(ctx: Ctx, run: () => T) { return storage.run(ctx,run); }
export function storeCtx(): Ctx | null { return storage.getStore() ?? null; }
