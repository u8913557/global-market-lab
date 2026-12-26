// shared/format — P3 自 shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { TW_SESSION_CLOSE_MIN, TW_SESSION_OPEN_MIN } from "../../../server/src/shared/constants";

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

export function fmtSigned(n: number): string {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + fmtInt(Math.abs(n));
}

export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(digits) + "%";
}

/** Signed percent that always carries a sign — zero renders "+0.00%",
 *  unlike fmtPct. Mirrors the server-side fmtSignedPct in actions.ts. */
export function fmtSignedPct(n: number, digits = 2): string {
  return (n >= 0 ? "+" : "−") + Math.abs(n).toFixed(digits) + "%";
}

/** Percentage-point difference: "+1.2 pp" / "−1.2 pp", zero unsigned
 *  (same zero convention as fmtPct). */
export function fmtPp(n: number, digits = 1): string {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(digits) + " pp";
}

export function fmtPrice(n: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export interface FmtYiOptions {
  /** Fraction digits when no tier matches (defaults 0 / 2). */
  minDigits?: number;
  maxDigits?: number;
  /** Prefix "+" / "−" (U+2212) and format the magnitude; zero stays
   *  unsigned. Without it a negative keeps Intl's ASCII hyphen. */
  signed?: boolean;
  /** Unit suffix, spacing included exactly as written. */
  unit?: "" | "億" | " 億" | " 億元";
  /** Thousands separators (default true). False with fixed digits
   *  formats through toFixed, so no separators ever appear. */
  grouping?: boolean;
  /** Magnitude tiers: the first tier whose atLeast |v| reaches wins
   *  (checked largest-first regardless of the order given); below
   *  every tier, minDigits/maxDigits apply. A tier's grouping
   *  overrides the top-level one — the tiered legacy form grouped
   *  only its top tier and used toFixed below it, and the two
   *  round differently at boundaries like 9.95 (toFixed rounds the
   *  exact binary value, Intl the shortest decimal form). */
  tiers?: ReadonlyArray<{
    atLeast: number;
    minDigits: number;
    maxDigits: number;
    grouping?: boolean;
  }>;
}

/** NT$ 億 amount, one implementation for what used to be six
 *  per-page fmtYi copies whose decimals, sign, unit spacing and
 *  grouping all differed (refactor item 14). The named wrappers
 *  below pin each surface's exact legacy behaviour — callers pick
 *  by wrapper, not by re-deriving options — and this generic form
 *  stays for a genuinely new combination. null renders "—";
 *  surfaces that never pass null keep their own null handling. */
export function fmtYi(v: number | null, opts: FmtYiOptions = {}): string {
  if (v == null) return "—";
  const tier = opts.tiers
    ? [...opts.tiers]
        .sort((a, b) => b.atLeast - a.atLeast)
        .find((t) => Math.abs(v) >= t.atLeast)
    : undefined;
  const minDigits = tier?.minDigits ?? opts.minDigits ?? 0;
  const maxDigits = tier?.maxDigits ?? opts.maxDigits ?? 2;
  const grouping = tier?.grouping ?? opts.grouping;
  const magnitude = opts.signed ? Math.abs(v) : v;
  const body =
    grouping === false && minDigits === maxDigits
      ? magnitude.toFixed(minDigits)
      : magnitude.toLocaleString("en-US", {
          minimumFractionDigits: minDigits,
          maximumFractionDigits: maxDigits,
          ...(grouping === false ? { useGrouping: false } : {}),
        });
  const sign = opts.signed ? (v > 0 ? "+" : v < 0 ? "−" : "") : "";
  return sign + body + (opts.unit ?? "");
}

/** 法人買超金額 board: signed, always 2 decimals, no thousands
 *  separators, no unit (the caller appends " 億"). */
export function fmtYiSigned2(v: number | null): string {
  return fmtYi(v, {
    signed: true,
    minDigits: 2,
    maxDigits: 2,
    grouping: false,
  });
}

/** 板塊資金流向： signed, always 1 decimal, grouped, no unit (the
 *  caller appends "億元" / "（億元）"). */
export function fmtYiSigned1(v: number | null): string {
  return fmtYi(v, { signed: true, minDigits: 1, maxDigits: 1 });
}

/** 同業比較營收／市值： unsigned, 0–2 decimals (0 once |v| reaches
 *  10000), grouped, " 億" included. */
export function fmtYiMax2(v: number | null): string {
  return fmtYi(v, {
    minDigits: 0,
    maxDigits: 2,
    unit: " 億",
    tiers: [{ atLeast: 10000, minDigits: 0, maxDigits: 0 }],
  });
}

/** 財報前瞻月營收： unsigned, always 2 decimals, grouped,
 *  " 億元" included. */
export function fmtYiFixed2Yuan(v: number | null): string {
  return fmtYi(v, { minDigits: 2, maxDigits: 2, unit: " 億元" });
}

/** 基本面三圖月營收： unsigned, three magnitude tiers (≥100 → 0
 *  decimals grouped, ≥1 → 1, below → 2, the lower two through
 *  toFixed as before), "億" with no space included. */
export function fmtYiTiered(v: number | null): string {
  return fmtYi(v, {
    minDigits: 2,
    maxDigits: 2,
    unit: "億",
    grouping: false,
    tiers: [
      { atLeast: 100, minDigits: 0, maxDigits: 0, grouping: true },
      { atLeast: 1, minDigits: 1, maxDigits: 1 },
    ],
  });
}

/** ETF 基金規模： unsigned, at most 1 decimal (not always 1),
 *  grouped, " 億" included. */
export function fmtYiMax1(v: number | null): string {
  return fmtYi(v, { minDigits: 0, maxDigits: 1, unit: " 億" });
}

/** ISO date "YYYY-MM-DD" → "MM/DD" for compact date labels. */
export function fmtMd(iso: string): string {
  return iso.slice(5).replace("-", "/");
}

/** True when `d` falls inside the TWSE continuous-session window
 *  in Asia/Taipei: Monday–Friday, 09:00–13:30. Exchange holidays
 *  are not modelled — a poll inside the window on a holiday just
 *  re-reads the last session's values, which is harmless. Drives
 *  the 持股／觀察名單 auto-refresh and its "盤中自動更新" label. */
export function isTwMarketOpen(d: Date): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const wd = get("weekday");
  if (wd === "Sat" || wd === "Sun") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= TW_SESSION_OPEN_MIN && minutes <= TW_SESSION_CLOSE_MIN;
}

export function chgCls(v: number | null | undefined): string {
  if (v == null || v === 0) return "flat";
  return v > 0 ? "up" : "down";
}

export function arrow(v: number | null | undefined): string {
  if (v == null || v === 0) return "";
  return v > 0 ? "▲ " : "▼ ";
}

/** Direction label shared by every prediction surface: long (default)
 *  偏漲／偏跌／持平, short 漲／跌／盤整; an unknown direction renders
 *  "—" in both styles. */
export function dirLabel(
  direction: string,
  style: "long" | "short" = "long",
): string {
  if (style === "short") {
    return direction === "up"
      ? "漲"
      : direction === "down"
        ? "跌"
        : direction === "flat"
          ? "盤整"
          : "—";
  }
  return direction === "up"
    ? "偏漲"
    : direction === "down"
      ? "偏跌"
      : direction === "flat"
        ? "持平"
        : "—";
}
