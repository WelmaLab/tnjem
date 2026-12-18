/* The API suite writes rows (fx-* fixtures, rate limits, sessions) into whatever
   DATABASE_URL points at. It must never be the developer's working database
   "tnajem": test/test-env.ts refuses to start the run when it is. Scratch DBs
   (tnajem_ctp_test, …) are fine. No database connection here. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { effectiveDatabaseUrl, refusedDatabase } from "./support/db-guard";

const API_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

test("refuses the working database tnajem, in any spelling of the URL", () => {
  for (const url of [
    "postgres://u:p@localhost:5432/tnajem",
    "postgresql://u:p@127.0.0.1/tnajem?sslmode=disable",
    "postgres://u:p@localhost:5432/TNAJEM",
    "postgres://u:p@localhost:5432/%74najem",
  ]) {
    assert.equal(refusedDatabase(url), "tnajem", url);
  }
});

test("a URL with no database name falls back to PGDATABASE, then the user name, like the driver", () => {
  assert.equal(refusedDatabase("postgres://tnajem:p@localhost:5432", {}), "tnajem");
  assert.equal(refusedDatabase("postgres://u:p@localhost:5432", { PGDATABASE: "tnajem" }), "tnajem");
  assert.equal(refusedDatabase("postgres://u:p@localhost:5432", { PGDATABASE: "tnajem_ctp_test" }), null);
});

test("scratch databases and a missing URL are allowed", () => {
  assert.equal(refusedDatabase("postgres://u:p@localhost:5432/tnajem_ctp_test"), null);
  assert.equal(refusedDatabase("postgres://u:p@localhost:5432/tnajem_test"), null);
  assert.equal(refusedDatabase(undefined), null);
});

test("the effective URL follows the API's order: process env, then .env.local, then .env", () => {
  const files = { ".env.local": "DATABASE_URL=postgres://l/one\n", ".env": "DATABASE_URL=postgres://e/two\n" };
  const read = (name: string) => files[name as keyof typeof files] ?? null;
  assert.equal(effectiveDatabaseUrl({ DATABASE_URL: "postgres://p/zero" }, read), "postgres://p/zero");
  assert.equal(effectiveDatabaseUrl({}, read), "postgres://l/one");
  assert.equal(effectiveDatabaseUrl({}, (n) => (n === ".env" ? files[".env"] : null)), "postgres://e/two");
  /* dotenv never overrides a key that is present, even blank */
  assert.equal(effectiveDatabaseUrl({ DATABASE_URL: "" }, read), "");
});

test("CI's throwaway database has a name the guard allows (CI runs this suite)", () => {
  const ci = readFileSync(join(API_ROOT, "..", "..", ".github", "workflows", "ci.yml"), "utf8");
  const url = /^\s*DATABASE_URL:\s*(\S+)\s*$/m.exec(ci)?.[1];
  const db = /^\s*POSTGRES_DB:\s*(\S+)\s*$/m.exec(ci)?.[1];
  assert.ok(url && db, "ci.yml declares DATABASE_URL and POSTGRES_DB");
  assert.equal(refusedDatabase(url), null);
  assert.equal(new URL(url).pathname.slice(1), db, "the URL names the service's database");
});

test("the suite preload exits before any test runs when DATABASE_URL names tnajem", () => {
  const run = (url: string) =>
    spawnSync(process.execPath, ["--import", "tsx", "--import", "./test/test-env.ts", "-e", "console.log('ran')"], {
      cwd: API_ROOT,
      env: { ...process.env, DATABASE_URL: url },
      encoding: "utf8",
    });
  const refused = run("postgres://u:p@localhost:5432/tnajem");
  assert.notEqual(refused.status, 0);
  assert.doesNotMatch(refused.stdout, /ran/);
  assert.match(refused.stderr, /refus/i);
  assert.doesNotMatch(refused.stderr, /u:p@/, "never echo the URL (it carries the password)");

  const allowed = run("postgres://u:p@localhost:5432/tnajem_ctp_test");
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /ran/);
});
