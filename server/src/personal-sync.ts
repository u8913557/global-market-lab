import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { z } from "./runtime";

const id = z.number().int().positive();
const day = z.iso.date();
const account = z.enum(["帳號一", "帳號二"]);
const symbol = z.string().regex(/^[0-9][0-9A-Z]{3,9}$/);
const money = z.number().min(0).max(1e12);
const holding = z.object({
  account, code: symbol, name: z.string().max(80),
  shares: z.number().int().min(0).max(1e10), averageCost: money,
});
const change = holding.extend({ revision: z.string().length(64).nullable() });
const draft = z.object({
  key: z.uuid(), account: z.union([account, z.literal("")]), symbol,
  name: z.string().max(80), exDate: day, payDate: day,
  units: money, perUnit: money, grossAmount: money, netAmount: money,
});
const updates = z.strictObject({
  holdings: z.array(change).max(5000),
  dividends: z.array(draft).max(5000),
  deletedDividends: z.array(id).max(5000),
});

type Holding = z.infer<typeof holding>;
type Trade = { id: number; account: string; symbol: string; name: string; side: string; shares: number; price: number };
type StoredHolding = Holding & { through: number };

export function personalSync(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS synced_holdings (
      account TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
      shares INTEGER NOT NULL, average_cost REAL NOT NULL, through_id INTEGER NOT NULL,
      PRIMARY KEY (account, code)
    );
    CREATE TABLE IF NOT EXISTS synced_dividend_requests (key TEXT PRIMARY KEY);
  `);
  const checkpoints = db.query<StoredHolding, []>(
    "SELECT account, code, name, shares, average_cost AS averageCost, through_id AS through FROM synced_holdings",
  );
  const trades = db.query<Trade, []>(
    "SELECT id, account, symbol, name, side, shares, price FROM real_trades ORDER BY date, id",
  );
  const saveHolding = db.query("INSERT OR REPLACE INTO synced_holdings VALUES (?, ?, ?, ?, ?, ?)");
  const registerDividend = db.query("INSERT OR IGNORE INTO synced_dividend_requests VALUES (?)");
  const saveDividend = db.query(`
    INSERT INTO dividend_records (symbol, account, name, ex_date, pay_date, units, per_unit,
      gross_amount, net_amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const deleteDividend = db.query("DELETE FROM dividend_records WHERE id = ?");
  const normalize = (value: string) =>
    value === "主要帳戶" ? "帳號一" : value === "第二帳戶" ? "帳號二" : value;
  const key = (account: string, code: string) => account + "/" + code;
  const revision = (value: Holding) => createHash("sha256").update(JSON.stringify([
    value.account, value.code, value.name, value.shares, value.averageCost,
  ])).digest("hex");

  function holdings() {
    const positions = new Map(checkpoints.all().map(row => [key(row.account, row.code), row]));
    const storedKeys = new Set(positions.keys());
    let lastTrade = 0;
    for (const trade of trades.all()) {
      lastTrade = Math.max(lastTrade, trade.id);
      const parsed = account.safeParse(normalize(trade.account));
      if (!parsed.success || !symbol.safeParse(trade.symbol).success) continue;
      const positionKey = key(parsed.data, trade.symbol);
      const position = positions.get(positionKey) ?? {
        account: parsed.data, code: trade.symbol, name: trade.name || trade.symbol,
        shares: 0, averageCost: 0, through: 0,
      };
      if (trade.id <= position.through) continue;
      if (trade.side === "buy") {
        const shares = position.shares + trade.shares;
        position.averageCost = (position.shares * position.averageCost + trade.shares * trade.price) / shares;
        position.shares = shares;
      } else {
        position.shares = Math.max(0, position.shares - trade.shares);
        if (!position.shares) position.averageCost = 0;
      }
      positions.set(positionKey, position);
    }
    return {
      lastTrade,
      values: [...positions.values()].map(({ through, ...row }) => ({
        ...row, checkpoint: storedKeys.has(key(row.account, row.code)), revision: revision(row),
      })),
    };
  }

  const dividendRows = db.query(`
    SELECT id, symbol, account, name, ex_date AS exDate, pay_date AS payDate,
      units, per_unit AS perUnit, gross_amount AS grossAmount, net_amount AS netAmount
    FROM dividend_records ORDER BY pay_date DESC, id DESC
  `);
  const snapshot = () => ({ holdings: holdings().values, dividends: dividendRows.all() });
  const write = db.transaction((body: z.infer<typeof updates>) => {
    const current = holdings();
    const indexed = new Map(current.values.map(row => [key(row.account, row.code), row]));
    for (const row of body.holdings) {
      const previous = indexed.get(key(row.account, row.code));
      if (revision(row) === previous?.revision) continue;
      if ((previous?.revision ?? null) !== row.revision) return null;
    }
    for (const row of body.holdings) {
      const previous = indexed.get(key(row.account, row.code));
      if (previous?.checkpoint && revision(row) === previous.revision) continue;
      saveHolding.run(row.account, row.code, row.name, row.shares, row.averageCost, current.lastTrade);
    }
    for (const row of body.dividends) {
      if (!registerDividend.run(row.key).changes) continue;
      const now = Date.now();
      saveDividend.run(row.symbol, row.account, row.name, row.exDate, row.payDate, row.units,
        row.perUnit, row.grossAmount, row.netAmount, now, now);
    }
    for (const rowId of body.deletedDividends) deleteDividend.run(rowId);
    return snapshot();
  });

  return { snapshot, write, updates };
}
