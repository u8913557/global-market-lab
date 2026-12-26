import {backups} from "./backups";
import {operations,jobKey} from "./operations";
import {taipeiTodayIso} from "./shared/taipei-date";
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
import { DividendSyncConflict, personalSync } from "./personal-sync";
import { ACCOUNT_LABELS } from "./account-labels";

const dbPath = process.env.DATABASE_PATH || "data/app.db";
mkdirSync(dirname(dbPath), { recursive: true });
const sqlite = new Database(dbPath);
sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder: "drizzle" });
const sync = personalSync(sqlite);

const dist = "client/dist/";
const user = process.env.APP_USERNAME || "admin";
const password = process.env.APP_PASSWORD;
const digest = (value: string) => createHash("sha256").update(value).digest();
const credentials = password ? digest("Basic " + Buffer.from(user + ":" + password).toString("base64")) : null;
const ops=operations(sqlite,!!credentials);
let active=0;
const snapshots=backups(sqlite,dirname(dbPath)+"/backups");
const input = z.object({ action: z.string(), args: z.unknown().optional() });

function error(message: string, status: number) {
  return Response.json({ error: message }, { status });
}

async function execute(...params:Parameters<typeof invoke>){
  active++;
  try{return await invoke(...params)}finally{active--}
}
async function invoke(name: keyof typeof Actions, args: unknown) {
  const action = Actions[name];
  const request = action.request.safeParse(args === undefined ? {} : args);
  if (!request.success) return { problem: z.prettifyError(request.error) };

  let invalidate = false;
  const ctx: Ctx = {
    db: <T extends Record<string, unknown>>() => db as unknown as BunSQLiteDatabase<T>,
    inference,
    personal: sync,
    invalidateQueries: () => { invalidate = true; },
  };
  // The selected handler and schema come from the same registry entry.
  const handler = action.handler as (context: Ctx, parsed: unknown) => unknown;
  const data = await handler(ctx, request.data);
  return { data: action.response.parse(data), invalidate };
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

    if(pathname==="/ops/receipt"){
      if(req.method!=="POST"||req.headers.get("x-gml")!=="1"||req.headers.get("sec-fetch-site")!=="same-origin")return error("Forbidden",403);
      const data=z.object({id:z.number().int().positive(),confirmed:z.boolean()}).safeParse(await req.json().catch(()=>null));
      if(!data.success||!sync.confirmReceipt(data.data.id,data.data.confirmed,taipeiTodayIso()))return error("Invalid receipt",400);
      return Response.json({ok:true});
    }
    if(pathname==="/ops/backup"){
      if(req.method!=="POST" || req.headers.get("x-gml")!=="1" || req.headers.get("sec-fetch-site")!=="same-origin")return error("Forbidden",403);
      try{
        const {action,name}=z.object({action:z.enum(["list","create","download","preview","restore"]),name:z.string().default("")}).parse(await req.json());
        if(action==="download")return new Response(Bun.file(snapshots.file(name)),{headers:{"Content-Disposition":"attachment; filename="+name,"Cache-Control":"no-store"}});
        if(action==="preview")return Response.json(snapshots.inspect(name));
        if(action==="restore"){
          if(active)return error("Busy",409);
          return Response.json({rollback:snapshots.restore(name)});
        }
        if(action==="create") snapshots.create("manual");
        return Response.json(snapshots.list());
      }catch{return error("Snapshot unavailable or incompatible",400)}
    }
    if(pathname.startsWith("/ops/")){try{return await ops.handle(req)}catch{return error("Operation failed",400)}}
    if (pathname === "/sync/android") return error("Update Android to the holdings and dividends sync version", 410);
    if (pathname === "/sync/personal") {
      if (!credentials) return error("Configure APP_PASSWORD to enable Android sync", 403);
      if (req.method === "GET") {
        return Response.json(sync.snapshot(), { headers: { "Cache-Control": "no-store" } });
      }
      if (req.method !== "PUT") return error("Method not allowed", 405);
      if (req.headers.get("sec-fetch-site") === "cross-site") return error("Forbidden", 403);
      if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
        return error("Expected application/json", 415);
      }
      const update = sync.updates.safeParse(await req.json().catch(() => null));
      if (!update.success) return error("Invalid personal records", 400);
      try {
        const result = sync.write.immediate(update.data);
        if (!result) return error("Holding or dividend changed since last sync; refresh before retrying", 409);
        ops.success("Android");
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        if (err instanceof DividendSyncConflict) {
          return error(`Dividend conflict: ${err.symbol} (${err.payDate})`, 409);
        }
        throw err;
      }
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
        const result = await execute(body.data.action as keyof typeof Actions, body.data.args);
        return result.problem ? error(result.problem, 400) : Response.json(result);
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
    if (pathname === "/" || pathname === "/index.html") {
      // Inject the deployment's account labels (env-customized,
      // generalized defaults otherwise) ahead of the client bundle.
      const html = (await file.text()).replace(
        '<script src="/main.js"',
        `<script>window.__ACCOUNT_LABELS__=${JSON.stringify(ACCOUNT_LABELS).replace(/</g, "\\u003c")};</script><script src="/main.js"`,
      );
      return new Response(req.method === "HEAD" ? null : html, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }
    return new Response(req.method === "HEAD" ? null : file, {
      headers: { "Content-Type": file.type, "Cache-Control": "no-cache" },
    });
  },
});

if (process.env.ENABLE_SCHEDULER !== "0") startScheduler(async (name, args) => {
  const key=jobKey(name,args);
  try {
  const result = await execute(name, args);
  if(result.problem || (result.data as {ok?:boolean})?.ok===false)ops.failure(key,"無有效結果");else ops.success(key);
  if (result.problem) throw new Error(result.problem);
  return result.data as { ok?: boolean; date?: string; targetDate?: string };
  } catch(e){ops.failure(key,"執行失敗");throw e}
}, sqlite,ops);
console.log("Global Market Lab listening on port", server.port);

function rotate(){
  try{
    const last=snapshots.list().find(x=>x.startsWith("auto-"));
    if(!last||Date.now()-Number(last.slice(5,18))>=86400000){
      snapshots.create("auto");ops.success("SQLite");
    }
  }catch{ops.failure("SQLite","備份失敗")}
}
if(process.env.AUTO_BACKUP!=="0")setInterval(rotate,3600000).unref();
