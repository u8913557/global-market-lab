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
  for (const root of ["server/src", "client/src", "drizzle"]) {
    for await (const file of new Glob("**/*.{ts,tsx,sql}").scan(root)) {
      const content = await Bun.file(root + "/" + file).text();
      if (forbidden.some(pattern => pattern.test(content))) bad.push(root + "/" + file);
    }
  }
  expect(bad).toEqual([]);
});
