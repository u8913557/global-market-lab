import {qk} from "./query-keys";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { publicDemo } from "./public-mode";

export type Portfolio = ApiResponse<typeof api, "getRealTrades">;
export function usePortfolio() {
  return useQuery({ queryKey: qk.realTrades(), queryFn: () => api.getRealTrades({}),
    staleTime: 30_000, refetchInterval: 60_000, enabled: !publicDemo });
}
export function useHeldCodes() {
  const { data } = usePortfolio();
  return new Set(data?.positions.filter(p => p.shares > 0).map(p => p.code));
}
