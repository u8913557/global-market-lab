import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { z } from "zod";
import type { personalSync } from "./personal-sync";

export { z };

export interface Ctx {
  db<T extends Record<string, unknown>>(): BunSQLiteDatabase<T>;
  invalidateQueries(): void;
  personal: Pick<ReturnType<typeof personalSync>, "positionSnapshot" | "checkpointThrough" | "checkpointRows"> & Partial<Pick<ReturnType<typeof personalSync>,"receiptStatus"|"funding"|"available"|"allocate">>;
  inference: {
    complete<S extends z.ZodType>(
      prompt: string,
      options: { schema: S; timeout_secs?: number },
    ): Promise<z.output<S>>;
  };
}

export function defineAction<Request extends z.ZodType, Response extends z.ZodType>(action: {
  description: string;
  request: Request;
  response: Response;
  handler(ctx: Ctx, args: z.output<Request>): z.input<Response> | Promise<z.input<Response>>;
}) {
  return action;
}

export type ActionsModule = Record<string, {
  description: string;
  request: z.ZodType;
  response: z.ZodType;
}>;
