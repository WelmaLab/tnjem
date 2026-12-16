/* DEV-ONLY ClicToPay recette runner. TEST SANDBOX ONLY.

     npx tsx tools/clictopay-recette/run.ts ctp06 | ctp07 | ctp08 | all
     npx tsx tools/clictopay-recette/run.ts extract --case CTP-08 [--all]
     npx tsx tools/clictopay-recette/run.ts extract --order TNJ-… [--all]

   Reads the repo's .env for CLICTOPAY_* and PAYMENTS_ENABLED like the API does
   (dotenv, already a dependency; this process only; nothing is printed from it),
   and refuses unless CLICTOPAY_ENV=test. Calls go through our adapter, which appends each one to .clictopay-recette/recette.log
   (git-ignored). The output is outcomes and codes only, never a credential.
   `extract` prints the raw response JSON for column G of the Cahier. */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { clicToPayFromEnv, DEFAULT_RECETTE_LOG } from "@tnajem/shared/clictopay";
import { assertRecetteEnv, ctp06, ctp07, ctp08, extract } from "./recette";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** .env into this process the way the API reads it (dotenv: a key already set in the
    real environment wins; in the file, the last duplicate wins). Nothing is printed. */
function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const [k, v] of Object.entries(parse(readFileSync(path)))) if (!(k in process.env)) process.env[k] = v;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };

  if (cmd === "extract") {
    const lines = extract(DEFAULT_RECETTE_LOG, { ctpCase: flag("--case"), orderNumber: flag("--order"), all: rest.includes("--all") });
    if (!lines.length) {
      console.log("No matching line in the recette log.");
      return;
    }
    for (const l of lines) {
      console.log(`# ${l.ts} · ${l.case ?? "(app)"} · ${l.endpoint} · ${l.orderNumber ?? "-"} · ${l.outcome}`);
      console.log(l.response);
    }
    return;
  }

  loadDotEnv(join(ROOT, ".env"));
  assertRecetteEnv(process.env);
  const provider = clicToPayFromEnv();
  const base = process.env.CLICTOPAY_RETURN_BASE_URL?.trim() || "http://localhost:3000";

  const run: Record<string, () => Promise<unknown>> = {
    ctp06: () => ctp06(provider, base),
    ctp07: () => ctp07(provider, base),
    ctp08: () => ctp08(provider),
  };
  const todo = cmd === "all" ? Object.keys(run) : cmd && cmd in run ? [cmd] : [];
  if (!todo.length) {
    console.error("usage: run.ts ctp06 | ctp07 | ctp08 | all | extract --case CTP-0x [--all] | extract --order <ref> [--all]");
    process.exitCode = 2;
    return;
  }
  for (const k of todo) {
    const r = await run[k]();
    console.log(`${k.toUpperCase().replace("CTP", "CTP-")}: ${JSON.stringify(r)}`);
  }
  console.log(`Recette log: ${DEFAULT_RECETTE_LOG}`);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
