import { inference } from "./inference";
import { z } from "./runtime";

try {
  await inference.complete('For this connection test, return {"ok":true}.', {
    schema: z.object({ ok: z.literal(true) }),
  });
  console.log("AI connection verified.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "AI connection failed.");
  process.exitCode = 1;
}
