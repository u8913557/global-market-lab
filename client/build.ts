import { cp, mkdir } from "node:fs/promises";
import { Actions } from "../server/src/actions";
import { z } from "zod";

const publicDemo = process.argv.includes("--public-demo");
const outdir = publicDemo ? "client/pages-dist" : "client/dist";

const actions = {
  addDividendRecord: Actions.addDividendRecord,
  addPriceAlert: Actions.addPriceAlert,
  addRealTrade: Actions.addRealTrade,
  addThesisUpdate: Actions.addThesisUpdate,
  addToWatchlistFromScreen: Actions.addToWatchlistFromScreen,
  askQuestion: Actions.askQuestion,
  getFactorScreener: Actions.getFactorScreener,
  getStockScreens: Actions.getStockScreens,
  getUsFactorScreener: Actions.getUsFactorScreener,
  getWatchlistAdditions: Actions.getWatchlistAdditions,
  removeWatchlistAddition: Actions.removeWatchlistAddition,
  saveThesis: Actions.saveThesis,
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
  items?: Schema;
  anyOf?: Schema[];
};

function fields(schema: Schema, required = false): object {
  if (schema.properties) {
    return Object.fromEntries(Object.entries(schema.properties).map(([key, child]) =>
      [key, fields(child, schema.required?.includes(key))],
    ));
  }
  // Array items (e.g. saveThesis.pillars / .ranges): the form binds
  // the item's fields, so recurse into the item schema.
  if (schema.items) return fields(schema.items, required);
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

await mkdir(outdir, { recursive: true });
if (publicDemo) {
  const html = await Bun.file("client/index.html").text();
  await Bun.write(`${outdir}/index.html`, html
    .replace('href="/theme.css"', 'href="./theme.css"')
    .replace('src="/main.js"', 'src="./main.js"')
    .replace("<title>", `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; form-action 'none'; object-src 'none'; base-uri 'none'" /><title>`));
} else {
  await cp("client/index.html", `${outdir}/index.html`);
}
const css = Bun.spawnSync([
  "bun", "node_modules/@tailwindcss/cli/dist/index.mjs", "-i", "client/src/theme.css", "-o", `${outdir}/theme.css`, "--minify",
], { stdout: "inherit", stderr: "inherit" });
if (css.exitCode !== 0) process.exit(css.exitCode);

const result = await Bun.build({
  entrypoints: [publicDemo?"client/src/public-main.tsx":"client/src/selfhost.ts"],
  outdir,
  target: "browser",
  splitting: true,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"', __PUBLIC_DEMO__: String(publicDemo) },
  naming: { entry: "main.js", chunk: "chunk-[hash].js" },
});
if (!result.success) throw new Error("Client build failed");
