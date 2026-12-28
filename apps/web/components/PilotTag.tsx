"use client";

import { useLocale } from "@/components/LocaleProvider";
import { Tag } from "@/components/ui";
import { bilingual } from "@/lib/i18n";
import { useAdultsOnly } from "@/lib/use-pilot-age";

/* Phase A+ · P4 (D12) — « Pilote · réservé aux 18 ans et + », and since pending-list · 5
   « Dès 13 ans… » once ALLOW_MINORS is on.

   The flag always comes from the server at runtime, never from the build:
     • a server page that renders per request passes `adultsOnly` (Explore);
     • a prerendered page (home) omits it, and the tag asks /api/pilot after
       hydration. Until the answer arrives nothing is shown — no claim from the
       build's environment.
   Neutral tag: it is information, not a warning and not a success. */
const copy = bilingual({
  fr: { adults: "Pilote · réservé aux 18 ans et +", minors: "Dès 13 ans · accord d'un parent avant 18 ans" },
  // The consent page's own Derija spelling ("للّي عمرهم 18 سنة وفوق").
  ar: { adults: "تجربة · للّي عمرهم 18 سنة وفوق", minors: "من 13 سنة · بموافقة الوليّ قبل 18 سنة" },
});

export function PilotTag({ adultsOnly, reserve = false }: { adultsOnly?: boolean; reserve?: boolean }) {
  const { locale } = useLocale();
  const known = useAdultsOnly(adultsOnly);
  if (known === null) {
    /* home v2 · E — `reserve` (the home hero): the tag ARRIVES after hydration, and
       wherever the eyebrow and the tag do not fit on one line its arrival wrapped the row
       and pushed the H1 down — the page's only layout shift. With `reserve` the tag's box
       is there from the first paint, invisible (and so out of the accessibility tree) and
       without data-e2e, until /api/pilot answers. */
    if (!reserve) return null;
    return (
      <Tag kind="neutral" className="pilot-tag" style={{ visibility: "hidden" }}>
        {copy[locale].adults}
      </Tag>
    );
  }
  return (
    <Tag kind="neutral" className="pilot-tag">
      <span data-e2e="pilot-tag" data-adults-only={known}>{known ? copy[locale].adults : copy[locale].minors}</span>
    </Tag>
  );
}
