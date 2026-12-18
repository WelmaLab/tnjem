/* The API suite writes rows into whatever DATABASE_URL points at. The developer's
   working database is "tnajem", and the suite must never run against it: run it
   through a scratch database (tnajem_<something>) instead. test/test-env.ts calls
   this before any test file loads. No dependency on src/: this runs first. */
import { parse } from "dotenv";

export const REFUSED_DATABASES = ["tnajem"] as const;

/** The DATABASE_URL the API will end up with: src/env.ts loads .env.local, then .env,
    and dotenv never overrides a key that is already present (even blank). */
export function effectiveDatabaseUrl(
  env: NodeJS.ProcessEnv,
  readFile: (name: ".env.local" | ".env") => string | null,
): string | undefined {
  if (env.DATABASE_URL !== undefined) return env.DATABASE_URL;
  for (const name of [".env.local", ".env"] as const) {
    const text = readFile(name);
    if (text == null) continue;
    const value = parse(text).DATABASE_URL;
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The refused database name this URL would connect to, or null when it is allowed.
    No database in the path means the driver's default: PGDATABASE, then the user. */
export function refusedDatabase(
  url: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!url?.trim()) return null;
  let name: string;
  try {
    const u = new URL(url);
    name = decodeURIComponent(u.pathname.replace(/^\/+/, "")) || env.PGDATABASE || decodeURIComponent(u.username);
  } catch {
    return null; // not a URL: the driver refuses it on its own
  }
  const hit = REFUSED_DATABASES.find((db) => db === name.trim().toLowerCase());
  return hit ?? null;
}
