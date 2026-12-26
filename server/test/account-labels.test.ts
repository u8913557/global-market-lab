import { describe, expect, test } from "bun:test";
import {
  DEFAULT_ACCOUNT_LABELS,
  accountLabelsFromEnv,
  resolveAccountLabels,
} from "../src/account-labels";

describe("account labels", () => {
  test("generalized defaults when unset", () => {
    expect(accountLabelsFromEnv({})).toEqual(DEFAULT_ACCOUNT_LABELS);
    expect(resolveAccountLabels({})).toEqual(DEFAULT_ACCOUNT_LABELS);
  });
  test("deployment env overrides, trimmed, phrasings derived", () => {
    const labels = accountLabelsFromEnv({
      ACCOUNT_1_LABEL: " Main ",
      ACCOUNT_2_LABEL: "Second",
    });
    expect(labels.account1Label).toBe("Main");
    expect(labels.account2Label).toBe("Second");
    expect(labels.account1Short).toBe("Main");
    expect(labels.account1MainLabel).toBe("Main主帳戶");
    expect(labels.account2SecondLabel).toBe("Second第二帳戶");
    expect(labels.careFundLabel).toBe("Second");
    expect(labels.careSharesLabel).toBe("Second股數");
    expect(labels.ownAccountLabel).toBe("自有（Main主帳戶）");
    expect(labels.careAccountLabel).toBe("Second（Second第二帳戶）");
  });
  test("explicit per-field env wins over derivations", () => {
    const labels = accountLabelsFromEnv({
      ACCOUNT_1_LABEL: "Main",
      ACCOUNT_1_SHORT: "M",
      CARE_FUND_LABEL: "Fund",
    });
    expect(labels.account1Short).toBe("M");
    expect(labels.careFundLabel).toBe("Fund");
    expect(labels.careAccountLabel).toBe("Fund（帳號二第二帳戶）");
  });
  test("empty or duplicate overrides fall back to defaults", () => {
    expect(
      accountLabelsFromEnv({ ACCOUNT_1_LABEL: "  " }).account1Label,
    ).toBe(DEFAULT_ACCOUNT_LABELS.account1Label);
    const dup = accountLabelsFromEnv({
      ACCOUNT_1_LABEL: "X",
      ACCOUNT_2_LABEL: "X",
    });
    expect(dup.account1Label).toBe(DEFAULT_ACCOUNT_LABELS.account1Label);
    expect(dup.account2Label).toBe(DEFAULT_ACCOUNT_LABELS.account2Label);
  });
});
