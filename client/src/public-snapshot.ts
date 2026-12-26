import { useQuery } from "@tanstack/react-query";
import { publicDemo } from "./public-mode";

type MarketSnapshot = {
  indices: {
    name: string;
    date: string;
    close: number;
    changePct: number;
    change?: number;
  }[];
  sectors: { date: string; rows: { name: string; changePct: number }[] };
};

export function usePublicSnapshot() {
  return useQuery({
    queryKey: ["public-market-snapshot"],
    enabled: publicDemo,
    staleTime: 60_000,
    queryFn: async (): Promise<MarketSnapshot> => {
      const response = await fetch("./market-snapshot.json");
      if (!response.ok) throw new Error("公開行情快照暫時無法讀取");
      return response.json();
    },
  });
}
