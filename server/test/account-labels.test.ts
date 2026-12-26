import { describe, expect, test } from "bun:test";
import {
  DEFAULT_ACCOUNT_1_LABEL,
  DEFAULT_ACCOUNT_2_LABEL,
  resolveAccountLabels,
} from "../src/account-labels";

describe("account labels", () => {
  test("generalized defaults when unset", () => {
    expect(resolveAccountLabels({})).toEqual([
      DEFAULT_ACCOUNT_1_LABEL,
      DEFAULT_ACCOUNT_2_LABEL,
    ]);
  });
  test("deployment env overrides, trimmed", () => {
    expect(
      resolveAccountLabels({
        ACCOUNT_1_LABEL: " Main ",
        ACCOUNT_2_LABEL: "Second",
      }),
    ).toEqual(["Main", "Second"]);
  });
  test("empty or duplicate overrides fall back to defaults", () => {
    expect(resolveAccountLabels({ ACCOUNT_1_LABEL: "  " })).toEqual([
      DEFAULT_ACCOUNT_1_LABEL,
      DEFAULT_ACCOUNT_2_LABEL,
    ]);
    expect(
      resolveAccountLabels({ ACCOUNT_1_LABEL: "X", ACCOUNT_2_LABEL: "X" }),
    ).toEqual([DEFAULT_ACCOUNT_1_LABEL, DEFAULT_ACCOUNT_2_LABEL]);
  });
});
