import { createHash, timingSafeEqual } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const token = process.env.CODEX_BRIDGE_TOKEN?.trim() || "";
if (token.length < 32) throw new Error("CODEX_BRIDGE_TOKEN must contain at least 32 characters.");
const digest = (value: string) => createHash("sha256").update(value).digest();
const authorized = digest("Bearer " + token);
let busy = false;

function validRequest(value: unknown): value is {
  model?: string;
  prompt: string;
  schema: object;
  timeoutSeconds: number;
} {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return (data.model === undefined || (typeof data.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(data.model))) &&
    typeof data.prompt === "string" && data.prompt.length > 0 &&
    data.schema !== null && typeof data.schema === "object" && !Array.isArray(data.schema) &&
    typeof data.timeoutSeconds === "number" && Number.isInteger(data.timeoutSeconds) &&
    data.timeoutSeconds >= 1 && data.timeoutSeconds <= 240;
}

Bun.serve({
  hostname: "0.0.0.0",
  port: 3001,
  idleTimeout: 255,
  maxRequestBodySize: 512 * 1024,
  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/infer") return new Response(null, { status: 404 });
    if (!timingSafeEqual(authorized, digest(request.headers.get("Authorization") ?? ""))) {
      return new Response(null, { status: 401 });
    }
    const input: unknown = await request.json().catch(() => null);
    if (!validRequest(input)) return new Response(null, { status: 400 });
    if (busy) return new Response(null, { status: 429 });
    busy = true;
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "market-codex-"));
      const output = join(dir, "response.json");
      const schemaFile = join(dir, "schema.json");
      await Bun.write(schemaFile, JSON.stringify(input.schema));
      const args = [
        "codex", "-a", "never", "exec", "--sandbox", "read-only",
        "--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check",
        "--disable", "shell_tool", "--disable", "plugins", "--disable", "hooks", "--disable", "memories",
        "-c", 'web_search="disabled"', "-c", 'forced_login_method="chatgpt"',
        "-c", 'cli_auth_credentials_store="file"',
        "--output-schema", schemaFile, "--output-last-message", output,
        ...(input.model ? ["--model", input.model] : []), "-",
      ];
      const child = Bun.spawn(args, {
        cwd: dir,
        env: {
          PATH: process.env.PATH || "/usr/bin:/bin",
          CODEX_HOME: process.env.CODEX_HOME || "/var/lib/codex",
          HOME: process.env.HOME || "/home/bun",
          LANG: "C.UTF-8",
        },
        stdin: new Blob(["Produce the requested structured result from the following input. Do not call tools.\n\n", input.prompt]),
        stdout: "ignore",
        stderr: "ignore",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(input.timeoutSeconds * 1000)]),
        killSignal: "SIGKILL",
      });
      if (await child.exited !== 0) return new Response(null, { status: 502 });
      const text = await Bun.file(output).text();
      if (!text.trim()) return new Response(null, { status: 502 });
      return Response.json({ text });
    } catch {
      return new Response(null, { status: 502 });
    } finally {
      try {
        if (dir) await rm(dir, { recursive: true, force: true });
      } finally {
        busy = false;
      }
    }
  },
});
