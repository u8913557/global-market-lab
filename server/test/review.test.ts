
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { personalSync } from "../src/personal-sync";
import { Actions } from "../src/actions";

function fixture() {
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  const personal = personalSync(sqlite);
  const ctx = { db: () => db, personal, invalidateQueries() {} } as any;
  return { sqlite, ctx, personal };
}
const holding = { account: "帳號一", code: "1234", name: "Fixture", shares: 100, averageCost: 10, revision: null };
const batch = { holdings: [holding], dividends: [], deletedDividends: [] };
test("a synced position is available even without a web trade", async () => {
  const { ctx, personal, sqlite } = fixture();
  personal.write.immediate(personal.updates.parse(batch));
  const action = Actions.getRealTrades;
  const data = action.response.parse(await action.handler(ctx, {}));
  expect(data.positions[0]?.shares).toBe(100);
  expect(data.trades).toHaveLength(0);
  sqlite.close();
});
