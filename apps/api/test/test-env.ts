import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { effectiveDatabaseUrl, refusedDatabase } from "./support/db-guard";

/* Preloaded by `npm run test` (tsx --import). The API treats an unset NODE_ENV as
   production (src/env.ts); unit tests run under "development" unless told otherwise.
   Not "test": the sign-in tests read the on-screen login code (devCode), and since
   VULN-008 that is shown only when NODE_ENV is exactly "development". */
process.env.NODE_ENV ||= "development";
/* Payments are OFF in the suite unless a test turns them on itself. A developer's
   .env may say PAYMENTS_ENABLED=1 (the ClicToPay sandbox); dotenv never overwrites
   a key that is already present, so this blank wins over it. */
process.env.PAYMENTS_ENABLED ??= "";

/* Never against the working database. The suite seeds and deletes rows; "tnajem" is
   the developer's own data. Resolved the way src/env.ts resolves it, and checked
   here, before any test file (or src/db) can open a connection. The URL itself is
   never printed: it carries the password. */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const refused = refusedDatabase(
  effectiveDatabaseUrl(process.env, (name) => {
    const p = join(REPO_ROOT, name);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  }),
);
if (refused) {
  console.error(
    `[api tests] Refusing to run: DATABASE_URL points at the working database "${refused}". ` +
      `Run the suite against a scratch database (e.g. tnajem_test) instead.`,
  );
  process.exit(1);
}
