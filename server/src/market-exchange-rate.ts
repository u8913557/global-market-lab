import { fetchYearBars } from "./market-daily-bars";
import { round2 } from "./shared-market-runtime";

export async function fetchUsdTwd(): Promise<{
  value: number;
  changePct: number;
  date: string;
} | null> {
  try {
    const bars = await fetchYearBars("TWD%3DX", "Asia/Taipei");
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2];
    if (!last || !prev || prev.close <= 0) return null;
    return {
      value: round2(last.close),
      changePct: round2((last.close / prev.close - 1) * 100),
      date: last.date,
    };
  } catch {
    return null;
  }
}
