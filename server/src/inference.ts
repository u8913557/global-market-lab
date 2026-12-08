import { z, type Ctx } from "./runtime";

const completions = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});
const messagesResponse = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
const codexResponse = z.object({ text: z.string().min(1) });
const providers = z.enum(["off", "openai", "claude", "local", "codex"]);
const openAiBase = "https://api.openai.com/v1";
const cloudModels = { openai: "gpt-6.2-sol", claude: "claude-haiku-5-5" };

function endpoint(base: string, path: string, allowHttp = false): URL {
  const url = new URL(base);
  if ((url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("AI endpoint must be a valid base URL without credentials, query or fragment.");
  }
  url.pathname = url.pathname.replace(/\/+$/, "") + path;
  return url;
}

export const inference: Ctx["inference"] = {
  async complete(prompt, { schema, timeout_secs = 90 }) {
    const configuredModel = process.env.AI_MODEL?.trim();
    const explicit = process.env.AI_PROVIDER?.trim();
    const customBase = process.env.AI_BASE_URL?.trim();
    const legacy = explicit ? "" : process.env.AI_API_KEY?.trim();
    const implicit = !configuredModel ? "off" : customBase && customBase.replace(/\/+$/, "") !== openAiBase ? "local" : "openai";
    const provider = providers.safeParse(explicit || implicit);
    if (!provider.success) throw new Error("AI_PROVIDER must be off, openai, claude, local, or codex.");
    const selected = provider.data;
    if (selected === "off") throw new Error("AI inference is disabled. Set AI_PROVIDER to enable it.");
    const model = configuredModel || (selected === "openai" || selected === "claude" ? cloudModels[selected] : undefined);
    if (!model && selected === "local") throw new Error("AI_MODEL is required for a local model.");

    const seconds = Number(process.env.AI_TIMEOUT_SECONDS?.trim() || timeout_secs);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 240) {
      throw new Error("AI_TIMEOUT_SECONDS must be between 1 and 240 seconds.");
    }
    const outputSchema = z.toJSONSchema(schema);
    const system = "Return only a JSON object matching this schema: " + JSON.stringify(outputSchema);
    const headers = new Headers({ "Content-Type": "application/json" });
    let url: URL;
    let body: object;

    if (selected === "codex") {
      const token = process.env.CODEX_BRIDGE_TOKEN?.trim();
      if (!token || token.length < 32) throw new Error("Set CODEX_BRIDGE_TOKEN to a random secret of at least 32 characters.");
      url = endpoint("http://codex-bridge:3001", "/infer", true);
      headers.set("Authorization", "Bearer " + token);
      body = { model, prompt, schema: outputSchema, timeoutSeconds: seconds };
    } else if (selected === "claude") {
      const key = process.env.ANTHROPIC_API_KEY?.trim();
      if (!key) throw new Error("ANTHROPIC_API_KEY is required for Claude.");
      url = endpoint("https://api.anthropic.com/v1", "/messages");
      headers.set("Authorization", "Bearer " + key);
      headers.set("anthropic-version", "2023-06-01");
      body = { model, system, max_tokens: 4096, messages: [{ role: "user", content: prompt }] };
    } else {
      const local = selected === "local";
      const base = local ? customBase : openAiBase;
      if (!base) throw new Error("AI_BASE_URL is required for a local model.");
      const key = local ? process.env.LOCAL_LLM_API_KEY?.trim() || legacy : process.env.OPENAI_API_KEY?.trim() || legacy;
      if (!key && !local) throw new Error("OPENAI_API_KEY is required for OpenAI.");
      if (key) headers.set("Authorization", "Bearer " + key);
      url = endpoint(base, "/chat/completions", local);
      body = {
        model,
        ...(!local || process.env.AI_LOCAL_JSON_MODE !== "0" ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
      };
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(seconds * 1000),
        body: JSON.stringify(body),
      });
    } catch {
      throw new Error("AI provider unreachable or timed out (" + selected + ").");
    }
    if (!response.ok) throw new Error("AI provider " + selected + " returned HTTP " + response.status + ".");
    try {
      const data: unknown = await response.json();
      const raw = selected === "codex"
        ? codexResponse.parse(data).text
        : selected === "claude"
          ? messagesResponse.parse(data).content.filter(({ type }) => type === "text").map(({ text }) => text ?? "").join("")
          : completions.parse(data).choices[0]!.message.content;
      const trimmed = raw.trim();
      const json = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? trimmed;
      return schema.parse(JSON.parse(json));
    } catch {
      throw new Error("AI provider " + selected + " did not return JSON matching the requested schema.");
    }
  },
};
