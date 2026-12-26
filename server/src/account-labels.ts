// Account display labels — generalized mechanism (shared code).
//
// Shared client/server code must reference these constants instead
// of hard-coding account label text. The 10-field AccountLabels
// interface and the generic defaults below are the same in every
// tree (Space / self-hosted / public); only the customization
// source differs per deployment — the private Space reads its
// private customization file, this self-hosted build reads the
// deployment environment (ACCOUNT_1_LABEL / ACCOUNT_2_LABEL, plus
// optional ACCOUNT_1_SHORT / ACCOUNT_2_SHORT /
// ACCOUNT_1_MAIN_LABEL / ACCOUNT_2_SECOND_LABEL / CARE_FUND_LABEL
// / CARE_SHARES_LABEL / OWN_ACCOUNT_LABEL / CARE_ACCOUNT_LABEL;
// see .env.example / compose.yaml). serve.ts injects the resolved
// labels into index.html so the client bundle uses the same labels
// without a rebuild. The two broker-account labels are also stored
// keys (real_trades.account, dividend_receipts.account,
// personal-sync checkpoints): customize before importing personal
// data, or migrate stored rows to the new labels first. Empty,
// whitespace-only, or duplicate broker-label overrides fall back
// to the defaults. Private label values live only in the
// deployment environment, never in this public repo.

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

/**
 * Customization from the deployment environment. When only the
 * broker labels are set, the short/main/second/fund phrasings are
 * derived from them so every display site follows the same
 * customization; explicit per-field variables win over derivations.
 */
export function accountLabelsFromEnv(
  env: Record<string, string | undefined>,
): AccountLabels {
  const pick = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value ? value : undefined;
  };
  let account1Label = pick("ACCOUNT_1_LABEL") ?? DEFAULT_ACCOUNT_1_LABEL;
  let account2Label = pick("ACCOUNT_2_LABEL") ?? DEFAULT_ACCOUNT_2_LABEL;
  if (account1Label === account2Label) {
    account1Label = DEFAULT_ACCOUNT_1_LABEL;
    account2Label = DEFAULT_ACCOUNT_2_LABEL;
  }
  const custom: Partial<AccountLabels> = {
    account1Label,
    account2Label,
    account1Short: pick("ACCOUNT_1_SHORT") ?? account1Label,
    account2Short: pick("ACCOUNT_2_SHORT") ?? account2Label,
    account1MainLabel:
      pick("ACCOUNT_1_MAIN_LABEL") ?? `${account1Label}主帳戶`,
    account2SecondLabel:
      pick("ACCOUNT_2_SECOND_LABEL") ?? `${account2Label}第二帳戶`,
    careFundLabel: pick("CARE_FUND_LABEL") ?? account2Label,
    careSharesLabel: pick("CARE_SHARES_LABEL") ?? `${account2Label}股數`,
  };
  const ownAccountLabel = pick("OWN_ACCOUNT_LABEL");
  if (ownAccountLabel) custom.ownAccountLabel = ownAccountLabel;
  const careAccountLabel = pick("CARE_ACCOUNT_LABEL");
  if (careAccountLabel) custom.careAccountLabel = careAccountLabel;
  return resolveAccountLabels(custom);
}

/** Effective labels for this deployment. */
export const ACCOUNT_LABELS: AccountLabels = accountLabelsFromEnv(process.env);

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
