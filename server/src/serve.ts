import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { Database } from "bun:sqlite";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { Actions } from "./actions";
import { inference } from "./inference";
import * as schema from "./schema";
import { startScheduler } from "./scheduler";
import { z, type Ctx } from "./runtime";

const dbPath = process.env.DATABASE_PATH || "data/app.db";
mkdirSync(dirname(dbPath), { recursive: true });
const sqlite = new Database(dbPath);
sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: "drizzle" });
sqlite.exec(`CREATE TABLE IF NOT EXISTS android_snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  payload TEXT NOT NULL
)`);
const readAndroidSnapshot = sqlite.query<{ revision: number; payload: string }, []>(
  "SELECT revision, payload FROM android_snapshot WHERE id = 1",
);
const writeAndroidSnapshot = sqlite.query(
  "INSERT OR REPLACE INTO android_snapshot (id, revision, payload) VALUES (1, ?, ?)",
);
const snapshotUpdate = z.object({
  revision: z.number().int().nonnegative(),
  payload: z.object({ version: z.literal(1), tables: z.record(z.string(), z.array(z.array(z.unknown()))), paperSince: z.string().nullable() }),
});

const dist = "client/dist/";
const user = process.env.APP_USERNAME || "admin";
const password = process.env.APP_PASSWORD;
const digest = (value: string) => createHash("sha256").update(value).digest();
const credentials = password ? digest("Basic " + Buffer.from(user + ":" + password).toString("base64")) : null;
const input = z.object({ action: z.string(), args: z.unknown().optional() });

function error(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

async function invoke(name: keyof typeof Actions, args: unknown) {
  const action = Actions[name];
  const request = action.request.safeParse(args === undefined ? {} : args);
  if (!request.success) return error(z.prettifyError(request.error), 400);

  let invalidate = false;
  const ctx: Ctx = {
    db: <T extends Record<string, unknown>>() => db as unknown as BunSQLiteDatabase<T>,
    inference,
    invalidateQueries: () => { invalidate = true; },
  };
  // The selected handler and schema come from the same registry entry.
  const handler = action.handler as (context: Ctx, parsed: unknown) => unknown;
  const data = await handler(ctx, request.data);
  return Response.json({ data: action.response.parse(data), invalidate });
}

const server = Bun.serve({
  hostname: "0.0.0.0",
  port: Number(process.env.PORT || "3000"),
  idleTimeout: 255,
  maxRequestBodySize: 1024 * 1024,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/healthz" && req.method === "GET") return new Response("ok");
    if (credentials && !timingSafeEqual(credentials, digest(req.headers.get("Authorization") || ""))) {
      return new Response("Authentication required", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="Global Market Lab", charset="UTF-8"' },
      });
    }

    if (pathname === "/sync/android") {
      if (!credentials) return error("Configure APP_PASSWORD to enable Android sync", 403);
      if (req.method === "GET") {
        const row = readAndroidSnapshot.get();
        return Response.json(
          { revision: row?.revision ?? 0, payload: row ? JSON.parse(row.payload) : null },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
      if (req.method !== "PUT") return error("Method not allowed", 405);
      if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        return error("Expected application/json", 415);
      }
      const update = snapshotUpdate.safeParse(await req.json().catch(() => null));
      if (!update.success) return error("Invalid Android snapshot", 400);
      const revision = readAndroidSnapshot.get()?.revision ?? 0;
      if (revision !== update.data.revision) return error("Android snapshot changed", 409);
      writeAndroidSnapshot.run(revision + 1, JSON.stringify(update.data.payload));
      return Response.json({ revision: revision + 1 });
    }

    if (pathname === "/actions") {
      if (req.method !== "POST") return error("Method not allowed", 405);
      if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        return error("Expected application/json", 415);
      }
      if (req.headers.get("sec-fetch-site") === "cross-site") return error("Forbidden", 403);
      const body = input.safeParse(await req.json().catch(() => null));
      if (!body.success) return error("Invalid action request", 400);
      if (!Object.hasOwn(Actions, body.data.action)) return error("Unknown action", 404);
      try {
        return await invoke(body.data.action as keyof typeof Actions, body.data.args);
      } catch (err) {
        console.error("Action failed:", body.data.action, err instanceof Error ? err.name : "UnknownError");
        return error("Action failed", 500);
      }
    }

    if (req.method !== "GET" && req.method !== "HEAD") return error("Method not allowed", 405);
    if (pathname !== "/" && !/^\/[A-Za-z0-9_-]+\.(?:js|css|html)$/.test(pathname)) {
      return error("Not found", 404);
    }
    const file = Bun.file(dist + (pathname === "/" ? "index.html" : pathname.slice(1)));
    if (!await file.exists()) return error("Not found", 404);
    return new Response(req.method === "HEAD" ? null : file, {
      headers: { "Content-Type": file.type, "Cache-Control": "no-cache" },
    });
  },
});

if (process.env.ENABLE_SCHEDULER !== "0") startScheduler(invoke);
console.log("Global Market Lab listening on port", server.port);
