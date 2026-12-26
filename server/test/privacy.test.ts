import { test, expect } from "bun:test";
import { Glob } from "bun";
import { existsSync } from "node:fs";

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
  // Every published text file: source trees, tests (this guard file
  // included -- its fragment assembly above keeps it from matching
  // itself), docs / scripts / CI, the client and server top levels,
  // and the repository root. Personal labels must not leak through
  // prose, configuration or automation either. The root "*" glob
  // covers extensionless files such as Dockerfile and bun.lock but
  // not dotfiles, so the published dotfiles are listed explicitly;
  // a local untracked .env is never scanned.
  const text = "{ts,tsx,css,html,json,md,txt,sql}";
  const scans: [string, string][] = [
    [".", "*"],
    ["server/src", `**/*.${text}`],
    ["server", `*.${text}`],
    ["server/test", `**/*.${text}`],
    ["client/src", `**/*.${text}`],
    ["client", `*.${text}`],
    ["drizzle", `**/*.${text}`],
    ["docs", "**/*.{md,yml,yaml,py,txt,json,sh,ts,tsx,sql}"],
    ["scripts", "**/*.{md,yml,yaml,py,txt,json,sh,ts,tsx,sql}"],
    [".github", "**/*.{md,yml,yaml,py,txt,json,sh,ts,tsx,sql}"],
  ];
  // The Docker build stage copies only a subset of the tree, so a
  // missing root is skipped there; a full checkout (CI) scans all.
  for (const [root, glob] of scans) {
    if (!existsSync(root)) continue;
    for await (const file of new Glob(glob).scan(root)) {
      await check(root === "." ? file : root + "/" + file);
    }
  }
  for (const file of [".dockerignore", ".env.example", ".gitignore"]) {
    if (existsSync(file)) await check(file);
  }
  expect(bad).toEqual([]);
});
