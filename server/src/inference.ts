import { z, type Ctx } from "./runtime";

const completion = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string() }),
  })).min(1),
});

export const inference: Ctx["inference"] = {
  async complete(prompt, { schema, timeout_secs = 90 }) {
    const model = process.env.AI_MODEL;
    if (!model) throw new Error("AI inference is disabled. Set AI_MODEL to enable it.");
    const base = (process.env.AI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (process.env.AI_API_KEY) headers.Authorization = "Bearer " + process.env.AI_API_KEY;

    const response = await fetch(base + "/chat/completions", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(timeout_secs * 1000),
      body: JSON.stringify({
        model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: "Return only a JSON object matching this schema: " + JSON.stringify(z.toJSONSchema(schema)) },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!response.ok) throw new Error("AI provider returned HTTP " + response.status);
    const result = completion.parse(await response.json());
    return schema.parse(JSON.parse(result.choices[0]!.message.content));
  },
};
