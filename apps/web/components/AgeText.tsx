"use client";
import { useAdultsOnly } from "@/lib/use-pilot-age";

/** One sentence with an age rule in it: `adults` while Tnajem is 18+, `minors` once
    ALLOW_MINORS is on (pending-list · 5). Until the server answers, the stricter text. */
export function AgeText({ adults, minors }: { adults: string; minors: string }) {
  return <>{useAdultsOnly() === false ? minors : adults}</>;
}
