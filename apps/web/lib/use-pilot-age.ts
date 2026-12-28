"use client";
import { useEffect, useState } from "react";

/* pending-list · 5 — is Tnajem adults-only right now? The running server's answer
   (GET /api/pilot reads ALLOW_MINORS per request), never the build's: prerendered pages
   ask after hydration. null = not known yet, or no answer: say nothing, or the 18+ text. */
let asked: Promise<boolean | null> | null = null;
export function useAdultsOnly(given?: boolean): boolean | null {
  const [v, setV] = useState<boolean | null>(null);
  useEffect(() => {
    if (given !== undefined) return;
    asked ??= fetch("/api/pilot", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { adultsOnly?: boolean } | null) => (typeof j?.adultsOnly === "boolean" ? j.adultsOnly : null))
      .catch(() => null);
    let live = true;
    void asked.then((a) => { if (a === null) asked = null; if (live) setV(a); });
    return () => { live = false; };
  }, [given]);
  return given ?? v;
}
