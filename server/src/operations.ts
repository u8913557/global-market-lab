export function jobKey(name: string, args: object) {
  const detail =
    "batch" in args
      ? args.batch
      : "kind" in args
        ? args.kind
        : "checkpoint" in args
          ? args.checkpoint
          : null;
  return detail ? name + " · " + String(detail) : name;
}
import type { Database } from "bun:sqlite";
import { BROKER_ACCOUNTS } from "./account-labels";
import { z } from "./runtime";

export function operations(db: Database, android: boolean) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS local_ops(name TEXT PRIMARY KEY,success INTEGER,failure INTEGER,detail TEXT)",
  );
  const ok = db.query(
    "INSERT INTO local_ops(name,success) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET success=excluded.success",
  );
  const fail = db.query(
    "INSERT INTO local_ops(name,failure,detail) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET failure=excluded.failure,detail=excluded.detail",
  );
  const success = (name: string) => ok.run(name, Date.now());
  const failure = (name: string, reason: string) =>
    fail.run(name, Date.now(), reason);
  const interval = () =>
    Number(
      (
        db
          .query("SELECT detail FROM local_ops WHERE name='interval'")
          .get() as { detail: string } | null
      )?.detail ?? 5,
    );
  const retry = new Map<string, number>();
  const next = new Map<string, () => Date | null>();
  async function handle(req: Request) {
    const path = new URL(req.url).pathname;
    if (
      req.headers.get("x-gml") !== "1" ||
      req.headers.get("sec-fetch-site") !== "same-origin"
    )
      return new Response(null, { status: 403 });
    if (path === "/ops/interval" && req.method === "POST") {
      const n = z
        .number()
        .int()
        .refine((v) => [0, 5, 10, 15, 30].includes(v))
        .parse(await req.json());
      db.query(
        "INSERT OR REPLACE INTO local_ops(name,detail) VALUES ('interval',?)",
      ).run(String(n));
      return Response.json(true);
    }
    if (path !== "/ops/status" || req.method !== "GET")
      return new Response(null, { status: 404 });
    const env = process.env;
    const ai =
      env.AI_PROVIDER ||
      (!env.AI_MODEL ? "off" : env.AI_BASE_URL ? "local" : "openai");
    const configured = !!(
      {
        off: false,
        openai: env.OPENAI_API_KEY || (!env.AI_PROVIDER && env.AI_API_KEY),
        claude: env.ANTHROPIC_API_KEY,
        codex: env.CODEX_BRIDGE_TOKEN,
        local: env.AI_BASE_URL && env.AI_MODEL,
      } as Record<string, unknown>
    )[ai];
    const jobs = db
      .query<
        {
          name: string;
          success: number | null;
          failure: number | null;
          detail: string | null;
        },
        []
      >("SELECT * FROM local_ops WHERE name!='interval' ORDER BY name")
      .all();
    return Response.json(
      {
        accounts: BROKER_ACCOUNTS,
        ai,
        configured,
        android,
        interval: interval(),
        scheduler: env.ENABLE_SCHEDULER !== "0",
        migration: db
          .query(
            "SELECT count(*) AS count,max(created_at) AS version FROM __drizzle_migrations",
          )
          .get(),
        version: env.APP_VERSION || "local",
        jobs: jobs.map((j) => ({
          ...j,
          retry: retry.get(j.name),
          next: next.get(j.name)?.()?.getTime(),
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  return { handle, success, failure, interval, next, retry };
}
