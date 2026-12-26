// Account display labels — generalized mechanism (shared code).
//
// Same 10-field AccountLabels interface and generic defaults as
// server/src/account-labels.ts (and the Space original); only the
// customization source differs. The server resolves the labels
// from its deployment environment and injects them into index.html
// as window.__ACCOUNT_LABELS__ (see serve.ts), so the client
// always matches the server's stored account keys; without
// injection (public demo, tests) the generalized defaults apply.
// A legacy injected [label1, label2] pair is still accepted, with
// the remaining phrasings derived from the pair. Private label
// values live only in the deployment environment, never in this
// public repo.

export type AccountLabels = {
  /** Short name of the first (main/own) account. */
  account1Short: string;
  /** Short name of the second account. */
  account2Short: string;
  /** Full broker-account label of the first account. */
  account1Label: string;
  /** Full broker-account label of the second account. */
  account2Label: string;
  /** "Main account" phrasing for the first account. */
  account1MainLabel: string;
  /** "Second account" phrasing for the second account. */
  account2SecondLabel: string;
  /** Name of the second account's purpose/fund, if any. */
  careFundLabel: string;
  /** Shares phrasing for the second account's fund. */
  careSharesLabel: string;
  /** Own-account view label (composite). */
  ownAccountLabel: string;
  /** Second-account view label (composite). */
  careAccountLabel: string;
};

/** Generic defaults — what a deployment shows with no customization. */
export const DEFAULT_ACCOUNT_LABELS: AccountLabels = {
  account1Short: "帳號一",
  account2Short: "帳號二",
  account1Label: "帳號一",
  account2Label: "帳號二",
  account1MainLabel: "帳號一主帳戶",
  account2SecondLabel: "帳號二第二帳戶",
  careFundLabel: "帳號二",
  careSharesLabel: "帳號二股數",
  ownAccountLabel: "自有（帳號一主帳戶）",
  careAccountLabel: "帳號二（帳號二第二帳戶）",
};

/**
 * Resolve the effective labels: customization overrides defaults
 * field by field; the two composite view labels are derived from
 * the resolved parts unless explicitly overridden.
 */
export function resolveAccountLabels(
  custom: Partial<AccountLabels>,
): AccountLabels {
  const merged = { ...DEFAULT_ACCOUNT_LABELS, ...custom };
  return {
    ...merged,
    ownAccountLabel:
      custom.ownAccountLabel ?? `自有（${merged.account1MainLabel}）`,
    careAccountLabel:
      custom.careAccountLabel ??
      `${merged.careFundLabel}（${merged.account2SecondLabel}）`,
  };
}




export const DEFAULT_ACCOUNT_1_LABEL = DEFAULT_ACCOUNT_LABELS.account1Label;
export const DEFAULT_ACCOUNT_2_LABEL = DEFAULT_ACCOUNT_LABELS.account2Label;

const LABEL_FIELDS = [
  "account1Short",
  "account2Short",
  "account1Label",
  "account2Label",
  "account1MainLabel",
  "account2SecondLabel",
  "careFundLabel",
  "careSharesLabel",
  "ownAccountLabel",
  "careAccountLabel",
] as const;

/** Effective labels from the server injection (object or legacy pair). */
export function accountLabelsFromInjected(injected: unknown): AccountLabels {
  if (Array.isArray(injected)) {
    const one = typeof injected[0] === "string" ? injected[0].trim() : "";
    const two = typeof injected[1] === "string" ? injected[1].trim() : "";
    let account1Label = one ? one : DEFAULT_ACCOUNT_1_LABEL;
    let account2Label = two ? two : DEFAULT_ACCOUNT_2_LABEL;
    if (account1Label === account2Label) {
      account1Label = DEFAULT_ACCOUNT_1_LABEL;
      account2Label = DEFAULT_ACCOUNT_2_LABEL;
    }
    return resolveAccountLabels({
      account1Label,
      account2Label,
      account1Short: account1Label,
      account2Short: account2Label,
      account1MainLabel: `${account1Label}主帳戶`,
      account2SecondLabel: `${account2Label}第二帳戶`,
      careFundLabel: account2Label,
      careSharesLabel: `${account2Label}股數`,
    });
  }
  if (injected != null && typeof injected === "object") {
    const record = injected as Record<string, unknown>;
    const custom: Partial<AccountLabels> = {};
    for (const field of LABEL_FIELDS) {
      const value = record[field];
      if (typeof value === "string" && value.trim()) {
        custom[field] = value.trim();
      }
    }
    if (
      custom.account1Label &&
      custom.account1Label === custom.account2Label
    ) {
      return resolveAccountLabels({});
    }
    // Composite labels arrive resolved from the server; keep them
    // only when the parts they were derived from are also present,
    // otherwise resolveAccountLabels re-derives them.
    return resolveAccountLabels(custom);
  }
  return resolveAccountLabels({});
}

export const ACCOUNT_LABELS: AccountLabels = accountLabelsFromInjected(
  (globalThis as { __ACCOUNT_LABELS__?: unknown }).__ACCOUNT_LABELS__,
);

export const ACCOUNT_1_SHORT = ACCOUNT_LABELS.account1Short;
export const ACCOUNT_2_SHORT = ACCOUNT_LABELS.account2Short;
export const ACCOUNT_1_LABEL = ACCOUNT_LABELS.account1Label;
export const ACCOUNT_2_LABEL = ACCOUNT_LABELS.account2Label;
export const ACCOUNT_1_MAIN_LABEL = ACCOUNT_LABELS.account1MainLabel;
export const ACCOUNT_2_SECOND_LABEL = ACCOUNT_LABELS.account2SecondLabel;
export const CARE_FUND_LABEL = ACCOUNT_LABELS.careFundLabel;
export const CARE_SHARES_LABEL = ACCOUNT_LABELS.careSharesLabel;
export const OWN_ACCOUNT_LABEL = ACCOUNT_LABELS.ownAccountLabel;
export const CARE_ACCOUNT_LABEL = ACCOUNT_LABELS.careAccountLabel;

// Broker account names in display order.
export const BROKER_ACCOUNTS = [ACCOUNT_1_LABEL, ACCOUNT_2_LABEL] as const;
export type BrokerAccountLabel = (typeof BROKER_ACCOUNTS)[number];
