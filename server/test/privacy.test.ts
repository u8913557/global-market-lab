import { test, expect } from "bun:test";
import { Glob } from "bun";

test("published source contains no account samples or personal seed actions", async () => {
  // Personal broker / family labels must never reach the public
  // tree. The words are assembled from fragments so this guard file
  // itself does not contain the literal strings it forbids (the
  // whole-tree grep before pushing must stay at zero hits).
  const personalLabels = [
    "台" + "銀",
    "凱" + "基",
    "母" + "親",
    "照護" + "基金",
  ];
  const forbidden = [
    new RegExp(personalLabels.join("|")),
    /\d{4,}\*{3,}\d{2,}/,
    /seed(?:InitialLedger|DividendRecords):\s*defineAction/,
    /const SEED_(?:DIVIDEND_RECORDS|OPENING)\s*(?::[^=]+)?=\s*\[\s*\{/,
    /bankAccount:\s*["'][^"']+["']/,
    /(?:APP_PASSWORD|CODEX_BRIDGE_TOKEN|AI_API_KEY)\s*=\s*["'][^"']+["']/,
  ];
  const bad: string[] = [];
  const check = async (path: string) => {
    const content = await Bun.file(path).text();
    if (forbidden.some(pattern => pattern.test(content))) bad.push(path);
  };
  // Source trees plus the published docs / scripts / CI text files:
  // personal labels must not leak through prose or automation either.
  const scans: [string, string][] = [
    ["server/src", "**/*.{ts,tsx,sql}"],
    ["client/src", "**/*.{ts,tsx,sql}"],
    ["drizzle", "**/*.{ts,tsx,sql}"],
    ["docs", "**/*.{md,yml,yaml,py,txt,json,sh,ts,tsx,sql}"],
    ["scripts", "**/*.{md,yml,yaml,py,txt,json,sh,ts,tsx,sql}"],
    [".github", "**/*.{md,yml,yaml,py,txt,json,sh,ts,tsx,sql}"],
  ];
  for (const [root, glob] of scans) {
    for await (const file of new Glob(glob).scan(root)) {
      await check(root + "/" + file);
    }
  }
  await check("README.md");
  expect(bad).toEqual([]);
});
