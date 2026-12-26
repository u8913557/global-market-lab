import { describe, expect, test } from "bun:test";
import {
  DEFAULT_ACCOUNT_LABEL_1,
  DEFAULT_ACCOUNT_LABEL_2,
  resolveAccountLabels,
} from "../src/account-labels";

describe("account labels", () => {
  test("generalized defaults when unset", () => {
    expect(resolveAccountLabels({})).toEqual([
      DEFAULT_ACCOUNT_LABEL_1,
      DEFAULT_ACCOUNT_LABEL_2,
    ]);
  });
  test("deployment env overrides, trimmed", () => {
    expect(
      resolveAccountLabels({
        ACCOUNT_LABEL_1: " Main ",
        ACCOUNT_LABEL_2: "Second",
      }),
    ).toEqual(["Main", "Second"]);
  });
  test("empty or duplicate overrides fall back to defaults", () => {
    expect(resolveAccountLabels({ ACCOUNT_LABEL_1: "  " })).toEqual([
      DEFAULT_ACCOUNT_LABEL_1,
      DEFAULT_ACCOUNT_LABEL_2,
    ]);
    expect(
      resolveAccountLabels({ ACCOUNT_LABEL_1: "X", ACCOUNT_LABEL_2: "X" }),
    ).toEqual([DEFAULT_ACCOUNT_LABEL_1, DEFAULT_ACCOUNT_LABEL_2]);
  });
});
