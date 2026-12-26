// Shared pure-module tests (P2, 2026-12-26): constants / math /
// taipei-date / watchlist 收斂後數值語意不變的迴歸測試。
import { describe, expect, test } from "bun:test";
import {
  CHANNEL_SLIPPAGE_BPS,
  CHANNEL_TARGET_BEARISH,
  CHANNEL_TARGET_BULLISH,
  DEFAULT_FEE_DISCOUNT,
  DEFAULT_SLIPPAGE_BPS,
  DIRECTION_DOWN_THRESHOLD,
  DIRECTION_UP_THRESHOLD,
  HIT_RATE_EFFECTIVE_THRESHOLD,
  HIT_RATE_INEFFECTIVE_THRESHOLD,
  TAIFEX_NIGHT_END_MIN,
  TAIFEX_NIGHT_START_MIN,
  TW_SESSION_CLOSE_GRACE_MIN,
  TW_SESSION_CLOSE_MIN,
  TW_SESSION_OPEN_MIN,
} from "../src/shared/constants";
import {
  dividendAmount,
  pctChange,
  pctChangeDiff,
  round2,
  valuePosition,
} from "../src/shared/math";
import {
  isoAddDays,
  rocSlashToIso,
  taipeiDateOffset,
  taipeiEpochSec,
  taipeiNowParts,
  taipeiTodayIso,
} from "../src/shared/taipei-date";
import {
  CLIENT_HOLDING_ORDER,
  OTC_SYMBOLS,
  US_WATCHLIST_ENTRIES,
  WATCHLIST_ENTRIES,
} from "../src/shared/watchlist";

describe("shared constants", () => {
  test("thresholds / costs / session windows keep P1 values", () => {
    expect(DIRECTION_UP_THRESHOLD).toBe(55);
    expect(DIRECTION_DOWN_THRESHOLD).toBe(45);
    expect(DEFAULT_FEE_DISCOUNT).toBe(0.6);
    expect(DEFAULT_SLIPPAGE_BPS).toBe(5);
    expect(CHANNEL_SLIPPAGE_BPS).toBe(5);
    expect(TW_SESSION_OPEN_MIN).toBe(540);
    expect(TW_SESSION_CLOSE_MIN).toBe(810);
    expect(TW_SESSION_CLOSE_GRACE_MIN).toBe(815);
    expect(TAIFEX_NIGHT_START_MIN).toBe(900);
    expect(TAIFEX_NIGHT_END_MIN).toBe(300);
    // P3: channel targets / hit-rate thresholds (same values as
    // the literals they replaced; hit-rate is a distinct semantic
    // from the direction thresholds despite the same numbers).
    expect(CHANNEL_TARGET_BULLISH).toBe(1.5);
    expect(CHANNEL_TARGET_BEARISH).toBe(0.5);
    expect(HIT_RATE_EFFECTIVE_THRESHOLD).toBe(55);
    expect(HIT_RATE_INEFFECTIVE_THRESHOLD).toBe(45);
  });
});

describe("shared math", () => {
  test("round2 / dividendAmount / valuePosition", () => {
    for (const v of [1.005, 2.675, 123456.789, -0.125]) {
      expect(round2(v)).toBe(Math.round(v * 100) / 100);
    }
    expect(dividendAmount(1.55, 2000)).toBe(3100);
    expect(valuePosition(43000, 31.35)).toBe(round2(43000 * 31.35));
    expect(valuePosition(1000, null)).toBeNull();
  });
  test("pctChange ratio form and pctChangeDiff diff form are exact", () => {
    for (const [cur, base] of [
      [110, 100],
      [36.5, 40.25],
      [38040.02, 37271.13],
    ] as const) {
      expect(pctChange(cur, base)).toBe((cur / base - 1) * 100);
      expect(pctChangeDiff(cur, base)).toBe(((cur - base) / base) * 100);
    }
  });
});

describe("shared taipei-date", () => {
  // 2026-12-26T16:30:00Z = 2026-12-27 00:30 Taipei (Sunday).
  const ms = Date.parse("2026-12-26T16:30:00Z");
  test("now parts / today / offset across the date boundary", () => {
    expect(taipeiTodayIso(ms)).toBe("2026-12-27");
    expect(taipeiNowParts(ms)).toEqual({
      today: "2026-12-27",
      minutes: 30,
      dow: 0,
      nowMs: ms,
    });
    expect(taipeiDateOffset(1, ms)).toBe("2026-12-26");
    expect(taipeiDateOffset(0, ms)).toBe("2026-12-27");
  });
  test("isoAddDays / rocSlashToIso / taipeiEpochSec", () => {
    expect(isoAddDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(isoAddDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(rocSlashToIso("115/12/01")).toBe("2026-12-01");
    expect(rocSlashToIso("bad")).toBe("");
    expect(taipeiEpochSec("2026-12-26", 540)).toBe(
      Date.parse("2026-12-26T09:00:00+08:00") / 1000,
    );
  });
});

describe("shared watchlist", () => {
  test("groups: 16 holding + 5 pick + 12 watchOnly, no dup symbols", () => {
    const by = (g: string) =>
      WATCHLIST_ENTRIES.filter((e) => e.group === g).length;
    expect(by("holding")).toBe(16);
    expect(by("pick")).toBe(5);
    expect(by("watchOnly")).toBe(12);
    expect(new Set(WATCHLIST_ENTRIES.map((e) => e.symbol)).size).toBe(33);
    expect(CLIENT_HOLDING_ORDER).toHaveLength(16);
    expect(new Set(CLIENT_HOLDING_ORDER)).toEqual(
      new Set(
        WATCHLIST_ENTRIES.filter((e) => e.group === "holding").map(
          (e) => e.symbol,
        ),
      ),
    );
    expect([...OTC_SYMBOLS].sort()).toEqual([
      "00679B",
      "00687B",
      "00937B",
      "7805",
    ]);
    expect(US_WATCHLIST_ENTRIES).toHaveLength(14);
  });
});
