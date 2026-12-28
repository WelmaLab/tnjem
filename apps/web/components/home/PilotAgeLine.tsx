"use client";

import type { AppLocale } from "@/lib/locale";
import { PILOT_AGE } from "@/lib/pilot-age-copy";
import { useAdultsOnly } from "@/lib/use-pilot-age";

/* december-sprint · D (D16) — who Tnajem is open to, on the home page: 18 and over, or
   (pending-list · 5, ALLOW_MINORS on) from 13 with a parent's consent.

   The home page is prerendered, so the line is TRUE only once the running server has said
   which (useAdultsOnly). Until then the sentence keeps its box (no layout shift) but is
   invisible, so out of the accessibility tree, and carries no data-e2e. */
export function PilotAgeLine({ locale, className }: { locale: AppLocale; className?: string }) {
  const adultsOnly = useAdultsOnly();
  if (adultsOnly === null) {
    return (
      <p className={className} style={{ visibility: "hidden" }} aria-hidden="true">
        {PILOT_AGE[locale].open}
      </p>
    );
  }
  return (
    <p className={className} data-e2e="home-age">
      {adultsOnly ? PILOT_AGE[locale].open : PILOT_AGE[locale].openMinors}
    </p>
  );
}
