import type { ComponentType } from "react";
// Optional platform capabilities. Shared pages remain usable without a host adapter.
export const platform: {
  Maintenance?: ComponentType;
  confirmReceipt?: (id: number, confirmed: boolean) => Promise<void>;
} = {};
