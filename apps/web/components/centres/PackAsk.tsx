"use client";

/* pending-list · 8 — « Demander ce pack »: a plain link to the form (it works with
   JavaScript off), which also tells the form which pack was asked for. */
export const PACK_EVENT = "tnajem:centre-pack";

export function PackAsk({ name, label }: { name: string; label: string }) {
  return (
    <a
      href="#demo"
      className="btn btn-outline btn-sm ce-pack-ask"
      aria-label={`${label} : ${name}`}
      data-e2e="centres-pack-ask"
      onClick={() => window.dispatchEvent(new CustomEvent(PACK_EVENT, { detail: name }))}
    >
      {label}
    </a>
  );
}
