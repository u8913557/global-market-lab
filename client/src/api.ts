import { QueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { Actions } from "../../server/src/actions";

type Registry = typeof Actions;
type Client = {
  [K in keyof Registry]: (args: z.input<Registry[K]["request"]>) => Promise<z.output<Registry[K]["response"]>>;
};

export type ApiRequest<T, K extends keyof T> = T[K] extends (args: infer A) => unknown ? A : never;
export type ApiResponse<T, K extends keyof T> = T[K] extends (args: never) => Promise<infer R> ? R : never;
export const queryClient = new QueryClient();

declare const __PUBLIC_DEMO__: boolean;

export const api = new Proxy({} as Client, {
  get(_target, action: string) {
    if (typeof __PUBLIC_DEMO__ !== "undefined" && __PUBLIC_DEMO__) {
      return async (args:unknown) => (await import("./public-fixture")).demoRead(action,args);
    }
    return async (args: unknown) => {
      const response = await fetch("/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, args }),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => ({}));
        throw new Error(problem.error || "Request failed (" + response.status + ")");
      }
      const { data, invalidate } = await response.json();
      if (invalidate) void queryClient.invalidateQueries({}, { cancelRefetch: false });
      return data;
    };
  },
});
