// Broker-account labels: generalized defaults, customizable per
// deployment. Shared code references these constants only, never a
// hard-coded label, so syncing shared files between the Space
// original and this self-hosted build needs no label scrubbing.
//
// Customization (private values stay out of this public repo):
// set ACCOUNT_1_LABEL / ACCOUNT_2_LABEL in the deployment
// environment (see .env.example / compose.yaml). serve.ts injects
// the resolved pair into index.html so the client bundle uses the
// same labels without a rebuild. Labels are also stored keys
// (real_trades.account, dividend_receipts.account, personal-sync
// checkpoints): customize before importing personal data, or
// migrate stored rows to the new labels first. Empty, whitespace-
// only, or duplicate overrides fall back to the defaults.
export const DEFAULT_ACCOUNT_1_LABEL = "帳號一";
export const DEFAULT_ACCOUNT_2_LABEL = "帳號二";

export function resolveAccountLabels(
  env: Record<string, string | undefined>,
): readonly [string, string] {
  const one = env.ACCOUNT_1_LABEL?.trim();
  const two = env.ACCOUNT_2_LABEL?.trim();
  const label1 = one ? one : DEFAULT_ACCOUNT_1_LABEL;
  const label2 = two ? two : DEFAULT_ACCOUNT_2_LABEL;
  return label1 === label2
    ? [DEFAULT_ACCOUNT_1_LABEL, DEFAULT_ACCOUNT_2_LABEL]
    : [label1, label2];
}

export const BROKER_ACCOUNTS = resolveAccountLabels(process.env);
export const ACCOUNT_1_LABEL = BROKER_ACCOUNTS[0];
export const ACCOUNT_2_LABEL = BROKER_ACCOUNTS[1];
export type BrokerAccountLabel = (typeof BROKER_ACCOUNTS)[number];
