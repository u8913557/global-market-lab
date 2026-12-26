// Broker-account labels: generalized defaults, customizable per
// deployment. Shared code references these constants only, never a
// hard-coded label, so syncing shared files between the Space
// original and this self-hosted build needs no label scrubbing.
//
// Customization (private values stay out of this public repo):
// set ACCOUNT_LABEL_1 / ACCOUNT_LABEL_2 in the deployment
// environment (see .env.example / compose.yaml). serve.ts injects
// the resolved pair into index.html so the client bundle uses the
// same labels without a rebuild. Labels are also stored keys
// (real_trades.account, dividend_receipts.account, personal-sync
// checkpoints): customize before importing personal data, or
// migrate stored rows to the new labels first. Empty, whitespace-
// only, or duplicate overrides fall back to the defaults.
export const DEFAULT_ACCOUNT_LABEL_1 = "帳號一";
export const DEFAULT_ACCOUNT_LABEL_2 = "帳號二";

export function resolveAccountLabels(
  env: Record<string, string | undefined>,
): readonly [string, string] {
  const one = env.ACCOUNT_LABEL_1?.trim();
  const two = env.ACCOUNT_LABEL_2?.trim();
  const label1 = one ? one : DEFAULT_ACCOUNT_LABEL_1;
  const label2 = two ? two : DEFAULT_ACCOUNT_LABEL_2;
  return label1 === label2
    ? [DEFAULT_ACCOUNT_LABEL_1, DEFAULT_ACCOUNT_LABEL_2]
    : [label1, label2];
}

export const BROKER_ACCOUNTS = resolveAccountLabels(process.env);
export const ACCOUNT_LABEL_1 = BROKER_ACCOUNTS[0];
export const ACCOUNT_LABEL_2 = BROKER_ACCOUNTS[1];
export type BrokerAccountLabel = (typeof BROKER_ACCOUNTS)[number];
