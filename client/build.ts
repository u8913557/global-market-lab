import { cp, mkdir } from "node:fs/promises";
import { Actions } from "../server/src/actions";
import { z } from "zod";

const actions = {
  addDividendRecord: Actions.addDividendRecord,
  addRealTrade: Actions.addRealTrade,
  getFactorScreener: Actions.getFactorScreener,
  getUsFactorScreener: Actions.getUsFactorScreener,
  setFocusTarget: Actions.setFocusTarget,
  runStrategyBacktest: Actions.runStrategyBacktest,
  runStrategyComparison: Actions.runStrategyComparison,
  runGridSearch: Actions.runGridSearch,
  runWalkForward: Actions.runWalkForward,
};

type Schema = {
  type?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  required?: string[];
  properties?: Record<string, Schema>;
  anyOf?: Schema[];
};

function fields(schema: Schema, required = false): object {
  if (schema.properties) {
    return Object.fromEntries(Object.entries(schema.properties).map(([key, child]) =>
      [key, fields(child, schema.required?.includes(key))],
    ));
  }
  const value = schema.anyOf?.find((part) => part.type !== "null") ?? schema;
  return {
    required,
    min: value.minimum,
    max: value.maximum,
    minLength: value.minLength,
    maxLength: value.maxLength,
    pattern: value.pattern?.replace(/^\^|\$$/g, ""),
    ...(value.type === "integer" && { step: 1 }),
  };
}

const formFields = Object.fromEntries(Object.entries(actions).map(([name, action]) =>
  [name, fields(z.toJSONSchema(action.request, { io: "input" }))],
));
await Bun.write("client/src/fields.generated.ts", "export const FIELDS = " + JSON.stringify(formFields, null, 2) + ";\n");

await mkdir("client/dist", { recursive: true });
await cp("client/index.html", "client/dist/index.html");
const css = Bun.spawnSync([
  "bun", "node_modules/@tailwindcss/cli/dist/index.mjs", "-i", "client/src/theme.css", "-o", "client/dist/theme.css", "--minify",
], { stdout: "inherit", stderr: "inherit" });
if (css.exitCode !== 0) process.exit(css.exitCode);

await Bun.build({
  entrypoints: ["client/src/main.tsx"],
  outdir: "client/dist",
  target: "browser",
  splitting: true,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  naming: { entry: "main.js", chunk: "chunk-[hash].js" },
});
