import {
  mkdirSync,
  readdirSync,
  renameSync,
  unlinkSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import type { Database } from "bun:sqlite";

export function backups(db: Database, dir: string) {
  const list = () =>
    readdirSync(dir)
      .filter(
        (x) =>
          /^(auto|manual|rollback)-\d{13}\.sqlite$/.test(x) &&
          lstatSync(join(dir, x)).isFile(),
      )
      .sort((a, b) => b.split("-")[1]!.localeCompare(a.split("-")[1]!));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  function file(name: string) {
    if (!list().includes(name)) throw Error("Unknown snapshot");
    return join(dir, name);
  }
  function create(kind: "auto" | "manual" | "rollback", keep = "") {
    const name = kind + "-" + Date.now() + ".sqlite";
    const target = join(dir, name);
    const tmp = target + "." + crypto.randomUUID();
    try {
      db.query("VACUUM INTO ?").run(tmp);
      renameSync(tmp, target);
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {}
      throw e;
    }
    for (const old of list()
      .filter((n) => n.startsWith(kind + "-"))
      .slice(kind === "auto" ? 7 : 3))
      if (old !== keep) unlinkSync(file(old));
    return name;
  }
  const schema = (prefix: string) =>
    db
      .query<
        { name: string; sql: string },
        []
      >("SELECT name,sql FROM " + prefix + ".sqlite_master WHERE sql IS NOT NULL ORDER BY name")
      .all();
  const version = (prefix: string) =>
    db
      .query(
        "SELECT hash,created_at FROM " +
          prefix +
          ".__drizzle_migrations ORDER BY created_at",
      )
      .all();
  function inspect(name: string, restore = false) {
    db.query("ATTACH DATABASE ? AS previous").run(file(name));
    try {
      if (
        JSON.stringify(schema("main")) !== JSON.stringify(schema("previous")) ||
        JSON.stringify(version("main")) !== JSON.stringify(version("previous"))
      )
        throw Error("Version mismatch");
      if (
        db
          .query<
            { integrity_check: string },
            []
          >("PRAGMA previous.integrity_check")
          .get()?.integrity_check !== "ok" ||
        db.query("PRAGMA previous.foreign_key_check").get()
      )
        throw Error("Invalid backup");
      const summary = db
        .query(
          "SELECT (SELECT count(*) FROM previous.synced_holdings) AS checkpoints,(SELECT count(*) FROM previous.real_trades) AS trades,(SELECT count(*) FROM previous.dividend_records) AS receipts,(SELECT count(*) FROM previous.__drizzle_migrations) AS migrations",
        )
        .get();
      if (restore) {
        const tables = db
          .query<
            { name: string },
            []
          >("SELECT name FROM main.sqlite_master WHERE type='table' AND (name NOT GLOB 'sqlite_*' OR name='sqlite_sequence') AND name NOT IN ('local_ops','__drizzle_migrations') ORDER BY name='sqlite_sequence'")
          .all();
        db.transaction(() => {
          db.exec("PRAGMA defer_foreign_keys=ON");
          for (const { name: n } of tables) {
            if (!/^\w+$/.test(n)) throw Error("Unknown table");
            db.exec('DELETE FROM main."' + n + '"');
          }
          for (const { name: n } of tables) {
            if (n === "sqlite_sequence")
              db.exec("DELETE FROM main.sqlite_sequence");
            db.exec(
              'INSERT INTO main."' + n + '" SELECT * FROM previous."' + n + '"',
            );
          }
          if (db.query("PRAGMA main.foreign_key_check").get())
            throw Error("Cannot restore");
        }).immediate();
      }
      return summary;
    } finally {
      db.exec("DETACH DATABASE previous");
    }
  }
  function restore(name: string) {
    inspect(name);
    const rollback = create("rollback", name);
    inspect(name, true);
    return rollback;
  }
  return { list, file, create, inspect, restore };
}
