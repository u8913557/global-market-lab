// Broker-account labels: generalized defaults, customizable per
// deployment. Shared code references these constants only, never a
// hard-coded label. The server resolves ACCOUNT_LABEL_1 /
// ACCOUNT_LABEL_2 from its environment and injects the pair into
// index.html as window.__ACCOUNT_LABELS__ (see serve.ts), so the
// client always matches the server's stored account keys; without
// injection (public demo, tests) the generalized defaults apply.
// Private label values live only in the deployment environment,
// never in this public repo.
export const DEFAULT_ACCOUNT_LABEL_1 = "帳號一";
export const DEFAULT_ACCOUNT_LABEL_2 = "帳號二";

export function resolveAccountLabels(
  injected: unknown,
): readonly [string, string] {
  if (Array.isArray(injected)) {
    const one = typeof injected[0] === "string" ? injected[0].trim() : "";
    const two = typeof injected[1] === "string" ? injected[1].trim() : "";
    const label1 = one ? one : DEFAULT_ACCOUNT_LABEL_1;
    const label2 = two ? two : DEFAULT_ACCOUNT_LABEL_2;
    if (label1 !== label2) return [label1, label2];
  }
  return [DEFAULT_ACCOUNT_LABEL_1, DEFAULT_ACCOUNT_LABEL_2];
}

export const BROKER_ACCOUNTS = resolveAccountLabels(
  (globalThis as { __ACCOUNT_LABELS__?: unknown }).__ACCOUNT_LABELS__,
);
export const ACCOUNT_LABEL_1 = BROKER_ACCOUNTS[0];
export const ACCOUNT_LABEL_2 = BROKER_ACCOUNTS[1];
export type BrokerAccountLabel = (typeof BROKER_ACCOUNTS)[number];
