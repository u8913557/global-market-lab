import {taipeiTodayIso} from "./shared/taipei-date";
import {applyTrade} from "./real-holdings-logic";
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { z } from "./runtime";
import { ACCOUNT_1_LABEL, ACCOUNT_2_LABEL, BROKER_ACCOUNTS } from "./account-labels";

const id = z.number().int().positive();
const day = z.iso.date();
const account = z.enum(BROKER_ACCOUNTS);
const symbol = z.string().regex(/^[0-9][0-9A-Z]{3,9}$/);
const money = z.number().min(0).max(1e12);
const holding = z.object({
  account, code: symbol, name: z.string().max(80),
  shares: z.number().int().min(0).max(1e10), averageCost: money,
});
const change = holding.extend({
  revision: z.string().length(64).nullable(),
  buyFeeCents: z.number().int().min(0).max(1e14).optional(),
});
const draft = z.object({
  key: z.uuid(), account: z.union([account, z.literal("")]), symbol,
  name: z.string().max(80), exDate: day, payDate: day,
  units: money, perUnit: money, grossAmount: money, netAmount: money,
}).refine(r=>r.payDate>=r.exDate && r.units>0);
const updates = z.strictObject({
  holdings: z.array(change).max(5000),
  dividends: z.array(draft).max(5000),
  deletedDividends: z.array(id).max(5000),
  deleteVersions: z.record(z.string(), z.number().int()).optional(),
}).refine(b => new Set(b.holdings.map(h => h.account + "/" + h.code)).size === b.holdings.length &&
  new Set(b.dividends.map(d => d.key)).size === b.dividends.length &&
  new Set(b.deletedDividends).size === b.deletedDividends.length, "Duplicate sync keys");

type Holding = z.infer<typeof holding>;
type Trade = { id: number; account: string; symbol: string; name: string; side: string; shares: number; price: number; feeCents: number };
type StoredHolding = Holding & { through: number; buyFeeCents: number };

export class DividendSyncConflict extends Error {
  constructor(readonly symbol: string, readonly payDate: string) {
    super("Dividend values differ from the existing receipt");
  }
}

export function personalSync(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reinvestments (id INTEGER PRIMARY KEY REFERENCES real_trades(id) ON DELETE CASCADE, cents INTEGER NOT NULL CHECK(cents>0));
    CREATE TABLE IF NOT EXISTS receipt_status (id INTEGER PRIMARY KEY REFERENCES dividend_records(id) ON DELETE CASCADE, confirmed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS portfolio_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS synced_holdings (
      account TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL,
      shares INTEGER NOT NULL, average_cost REAL NOT NULL, through_id INTEGER NOT NULL,
      PRIMARY KEY (account, code)
    );
    CREATE TABLE IF NOT EXISTS synced_dividend_requests (key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS holdings_fee_imported (account TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS holdings_fee_import_revision (
      account TEXT NOT NULL, code TEXT NOT NULL, old_revision TEXT NOT NULL, new_revision TEXT NOT NULL,
      PRIMARY KEY (account, code)
    );
  `);
  if (!db.query<{ name: string }, []>("PRAGMA table_info(synced_holdings)").all().some(c => c.name === "buy_fee_cents")) {
    db.exec("ALTER TABLE synced_holdings ADD COLUMN buy_fee_cents INTEGER NOT NULL DEFAULT 0");
  }
  const checkpoints = db.query<StoredHolding, []>(
    "SELECT account, code, name, shares, average_cost AS averageCost, through_id AS through, buy_fee_cents AS buyFeeCents FROM synced_holdings",
  );
  const trades = db.query<Trade, []>(
    "SELECT id, account, symbol, name, side, shares, price, fee_cents AS feeCents FROM real_trades ORDER BY date, id",
  );
  const saveHolding = db.query("INSERT OR REPLACE INTO synced_holdings (account,code,name,shares,average_cost,through_id,buy_fee_cents) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const registerDividend = db.query("INSERT OR IGNORE INTO synced_dividend_requests VALUES (?)");
  const saveDividend = db.query(`
    INSERT INTO dividend_records (symbol, account, name, ex_date, pay_date, units, per_unit,
      gross_amount, net_amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const findDividends = db.query<{ units: number; perUnit: number; grossAmount: number; netAmount: number }, [string, string, string, string, string]>(
    "SELECT units, per_unit AS perUnit, gross_amount AS grossAmount, net_amount AS netAmount FROM dividend_records WHERE symbol=? AND ex_date=? AND pay_date=? AND account IN (?, ?)",
  );
  db.exec("CREATE TABLE IF NOT EXISTS personal_sync_log (at_ms INTEGER, holdings INTEGER, additions INTEGER, removals INTEGER)");
  const version = db.query<{v:number},[number]>("SELECT updated_at AS v FROM dividend_records WHERE id=?");
  const deleteDividend = db.query("DELETE FROM dividend_records WHERE id = ?");
  const normalize = (value: string) =>
    value === "主要帳戶" ? ACCOUNT_1_LABEL : value === "第二帳戶" ? ACCOUNT_2_LABEL : value;
  const key = (account: string, code: string) => account + "/" + code;
  const revision = (value: Holding & { buyFeeCents?: number }) => createHash("sha256").update(JSON.stringify([
    value.account, value.code, value.name, value.shares, value.averageCost,
    ...(value.buyFeeCents ? [value.buyFeeCents] : []),
  ])).digest("hex");
  // Cost basis follows the Space convention: averageCost already
  // includes buy fees (broker 持有成本), so no separate fee amount
  // is ever added on top. Legacy rows / sync clients that still
  // carry buyFeeCents apart from a fee-exclusive averageCost are
  // folded once into averageCost and the fee field zeroed, which
  // keeps the total identical and prevents double counting.
  const foldFee = <T extends Holding & { buyFeeCents?: number }>(row: T): T => {
    const fee = row.buyFeeCents ?? 0;
    if (!fee) return { ...row, buyFeeCents: 0 };
    return {
      ...row,
      averageCost: row.shares > 0 ? (row.shares * row.averageCost + fee / 100) / row.shares : 0,
      buyFeeCents: 0,
    };
  };
  // One-time migration of stored checkpoints written under the old
  // fee-exclusive model; import-revision mappings are re-pointed at
  // the folded revision so older clients can still sync.
  db.transaction(() => {
    for (const row of checkpoints.all()) {
      if (!row.buyFeeCents) continue;
      const folded = foldFee(row);
      saveHolding.run(folded.account, folded.code, folded.name, folded.shares,
        folded.averageCost, folded.through, 0);
      db.query("UPDATE holdings_fee_import_revision SET new_revision=? WHERE account=? AND code=?")
        .run(revision(folded), row.account, row.code);
    }
  }).immediate();

  function holdings(tradeRows = trades.all()) {
    const positions = new Map(checkpoints.all().map(row => [key(row.account, row.code), row]));
    const storedKeys = new Set(positions.keys());
    let lastTrade = 0;
    for (const trade of tradeRows) {
      lastTrade = Math.max(lastTrade, trade.id);
      const parsed = account.safeParse(normalize(trade.account));
      if (!parsed.success || !symbol.safeParse(trade.symbol).success) continue;
      const positionKey = key(parsed.data, trade.symbol);
      const position = positions.get(positionKey) ?? {
        account: parsed.data, code: trade.symbol, name: trade.name || trade.symbol,
        shares: 0, averageCost: 0, through: 0, buyFeeCents: 0,
      };
      if (trade.id <= position.through) continue;
      const next = applyTrade({shares:position.shares,cost:position.averageCost*position.shares},
        {...trade,side:trade.side==="buy"?"buy":"sell"});
      position.shares=next.shares;
      if(!next.shares) position.averageCost=0;
      else if(trade.side==="buy") position.averageCost=next.cost/next.shares;
      position.buyFeeCents=0;
      positions.set(positionKey, position);
    }
    return {
      lastTrade,
      values: [...positions.values()].map(({ through, ...row }) => ({
        ...row, checkpoint: storedKeys.has(key(row.account, row.code)), revision: revision(row),
      })),
    };
  }

  db.transaction(() => {
    const current = holdings();
    for (const [name, value] of [
      [ACCOUNT_1_LABEL, Bun.env.HOLDINGS_ACCOUNT_1_BUY_FEES],
      [ACCOUNT_2_LABEL, Bun.env.HOLDINGS_ACCOUNT_2_BUY_FEES],
    ] as const) {
      const cents = Math.round(Number(value) * 100);
      if (!Number.isSafeInteger(cents) || cents <= 0) continue;
      const rows = current.values.filter(row => row.account === name && row.shares > 0)
        .sort((a, b) => a.code.localeCompare(b.code));
      const total = rows.reduce((sum, row) => sum + row.shares * row.averageCost, 0);
      if (total <= 0 || !db.query("INSERT OR IGNORE INTO holdings_fee_imported VALUES (?)").run(name).changes) continue;
      let cost = 0;
      let allocated = 0;
      for (const row of rows) {
        cost += row.shares * row.averageCost;
        const next = Math.round(cents * (cost / total));
        const folded = foldFee({ ...row, buyFeeCents: next - allocated });
        saveHolding.run(row.account, row.code, row.name, row.shares, folded.averageCost, current.lastTrade, 0);
        db.query("INSERT INTO holdings_fee_import_revision VALUES (?, ?, ?, ?)")
          .run(row.account, row.code, row.revision, revision(folded));
        allocated = next;
      }
    }
  }).immediate();

  const dividendRows = db.query(`
    SELECT id, updated_at AS version, symbol, account, name, ex_date AS exDate, pay_date AS payDate,
      units, per_unit AS perUnit, gross_amount AS grossAmount, net_amount AS netAmount
    FROM dividend_records ORDER BY pay_date DESC, id DESC
  `);
  const snapshot = () => ({ holdingFees: true, holdings: holdings().values, dividends: dividendRows.all() });
  const positionSnapshot = () => holdings().values;
  const checkpointThrough = (account: string, code: string) =>
    checkpoints.all().find(row => row.account === account && row.code === code)?.through ?? 0;
  // Raw synced checkpoints (the 問一問 holdings basis): the
  // broker-screenshot positions per account, BEFORE the manual
  // real_trades on top — positionSnapshot() already has those
  // trades applied, which the Q&A must not apply a second time.
  const checkpointRows = () =>
    checkpoints.all().map((row) => ({
      account: row.account,
      code: row.code,
      name: row.name,
      shares: row.shares,
      averageCost: row.averageCost,
      through: row.through, buyFeeCents: row.buyFeeCents,
    }));
  const write = db.transaction((body: z.infer<typeof updates>) => {
    // Legacy Android clients only send IDs. New clients may opt into version checks.
    if (body.deleteVersions && body.deletedDividends.some(id => version.get(id)?.v !== body.deleteVersions?.[id])) return null;
    const tradeRows = trades.all();
    const current = holdings(tradeRows);
    const indexed = new Map(current.values.map(row => [key(row.account, row.code), row]));
    // Older clients may still send a fee-exclusive averageCost plus
    // buyFeeCents; fold before revision checks so retries of the
    // same batch match the stored (folded) revision.
    const incoming = body.holdings.map(row => foldFee({ ...row, buyFeeCents: row.shares ? row.buyFeeCents ?? 0 : 0 }));
    const skipImported = new Set<string>();
    for (const row of incoming) {
      const previous = indexed.get(key(row.account, row.code));
      if (revision(row) === previous?.revision) continue;
      const imported = db.query<{ old_revision: string; new_revision: string }, [string, string]>(
        "SELECT old_revision, new_revision FROM holdings_fee_import_revision WHERE account=? AND code=?",
      ).get(row.account, row.code);
      if (imported && imported.new_revision === previous?.revision) {
        // Client still based on the pre-import snapshot: an exact
        // resend is a no-op (writing it would erase the folded
        // fee); changed values must re-base on the folded snapshot.
        if (revision(row) === imported.old_revision) { skipImported.add(key(row.account, row.code)); continue; }
        if (row.revision === imported.old_revision) return null;
      }
      if ((previous?.revision ?? null) === row.revision) continue;
      if (!imported || imported.old_revision !== row.revision || imported.new_revision !== previous?.revision) return null;
    }
    for (const row of incoming) {
      if (skipImported.has(key(row.account, row.code))) continue;
      const previous = indexed.get(key(row.account, row.code));
      if (previous && revision(row) === previous.revision) continue;
      saveHolding.run(row.account, row.code, row.name, row.shares, row.averageCost, current.lastTrade, row.buyFeeCents);
      db.query("DELETE FROM holdings_fee_import_revision WHERE account=? AND code=?").run(row.account, row.code);
    }
    // Apply removals before replacements. A later conflict rolls the entire batch back.
    for (const rowId of body.deletedDividends) deleteDividend.run(rowId);
    for (const row of body.dividends) {
      const replay=!registerDividend.run(row.key).changes;
      const legacyAccount = row.account === ACCOUNT_1_LABEL ? "主要帳戶" :
        row.account === ACCOUNT_2_LABEL ? "第二帳戶" : "";
      const existing = findDividends.all(row.symbol, row.exDate, row.payDate, row.account, legacyAccount);
      if (existing.length > 0) {
        if (existing.every(receipt => receipt.units === row.units && receipt.perUnit === row.perUnit &&
          receipt.grossAmount === row.grossAmount && receipt.netAmount === row.netAmount)) continue;
        throw new DividendSyncConflict(row.symbol, row.payDate);
      }
      if(replay){
        // A key may be retried, but cannot silently consume a deletion.
        if(body.deletedDividends.length)throw new DividendSyncConflict(row.symbol,row.payDate);
        continue;
      }
      const now = Date.now();
      saveDividend.run(row.symbol, row.account, row.name, row.exDate, row.payDate, row.units,
        row.perUnit, row.grossAmount, row.netAmount, now, now);
    }
    if(body.deletedDividends.length && available("",taipeiTodayIso())<0)throw new DividendSyncConflict("已再投入股息","餘額不足");
    if (incoming.length || body.dividends.length || body.deletedDividends.length) {
      db.query("INSERT INTO personal_sync_log VALUES (?,?,?,?)").run(Date.now(), incoming.length, body.dividends.length, body.deletedDividends.length);
      db.exec("DELETE FROM personal_sync_log WHERE rowid <= (SELECT MAX(rowid) - 500 FROM personal_sync_log)");
    }
    return { holdingFees: true, holdings: holdings(tradeRows).values, dividends: dividendRows.all() };
  });

  const receiptStatus=()=>new Map(db.query<{id:number;confirmed:number},[]>("SELECT * FROM receipt_status").all().map(r=>[r.id,!!r.confirmed]));
  const confirmReceipt=(id:number,confirmed:boolean,today:string)=>!confirmed&&available("",today,id)<0?0:db.query(
    "INSERT OR REPLACE INTO receipt_status SELECT id, ? FROM dividend_records WHERE id=? AND (pay_date<=? OR ?=0)"
  ).run(Number(confirmed),id,today,Number(confirmed)).changes;
  const funding=()=>new Map(db.query<{id:number;cents:number},[]>("SELECT * FROM reinvestments").all().map(r=>[r.id,r.cents]));
  // A backdated allocation may not consume funds already used by a later buy.
  function available(day:string,today:string,exclude=-1){
    const events=db.query<{day:string;cents:number},[string,number]>(`
      SELECT pay_date day, CAST(ROUND(net_amount*100) AS INTEGER) cents FROM dividend_records d
      LEFT JOIN receipt_status s ON s.id=d.id
      WHERE pay_date<=? AND coalesce(s.confirmed,1)=1 AND d.id<>?
      UNION ALL SELECT date,-cents FROM real_trades JOIN reinvestments USING(id)
      ORDER BY day,cents DESC`).all(today,exclude);
    let balance=0,min=Infinity;
    for(const e of events){
      if(e.day>day)min=Math.min(min,balance);
      balance+=e.cents;
    }
    return Math.min(min,balance);
  }
  const allocate=(id:number,cents:number)=>db.query("INSERT INTO reinvestments VALUES (?,?)").run(id,cents);
  return { funding,available,allocate,receiptStatus,confirmReceipt,snapshot, positionSnapshot, checkpointThrough, checkpointRows, write, updates };
}
