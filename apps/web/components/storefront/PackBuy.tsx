"use client";
import { useEffect, useState } from "react";
import { orderPath } from "@tnajem/shared/card-payment";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { useAppliedPromo } from "@/components/pricing/promo-store";
import { getMyOrders } from "@/app/actions-payments";
import { bilingual } from "@/lib/i18n";

/* pending-list · 1 — « Acheter » on a fiche, and the line under the list. The page is ISR
   HTML shared by everyone, so whether card payment exists and what this visitor bought are
   asked in the browser. With payments off nothing changes: no button, the same note. */

const copy = bilingual({
  fr: { buy: "Acheter", mine: "Dans tes fiches", note: "Paiement par carte. Le fichier s'ouvre dans « Mes fiches » dès que le paiement est confirmé." },
  ar: { buy: "اشري", mine: "في ملفاتك", note: "الخلاص بالكارطة. الملف يتحلّ في « ملفاتي » كيف يتأكّد الخلاص." },
});

type Orders = { packs: string[]; sellable: string[] } | null;
const cache = new Map<string, Promise<Orders>>();
function useOrders(slug: string): Orders {
  const [o, setO] = useState<Orders>(null);
  useEffect(() => {
    let p = cache.get(slug);
    if (!p) {
      p = getMyOrders(slug).then((r) => (r.ok ? { packs: r.packs ?? [], sellable: r.sellable ?? [] } : null)).catch(() => null);
      cache.set(slug, p);
      void p.finally(() => setTimeout(() => cache.delete(slug), 5_000)); // one call for the whole list, fresh on the next visit
    }
    let alive = true;
    void p.then((v) => alive && setO(v));
    return () => { alive = false; };
  }, [slug]);
  return o;
}

export function PackBuy({ slug, packId }: { slug: string; packId: string }) {
  const { locale } = useLocale();
  const c = copy[locale];
  const orders = useOrders(slug);
  const code = useAppliedPromo(slug);
  if (!orders) return null;
  if (orders.packs.includes(packId)) return <Link href="/student/fiches" className="btn btn-ghost btn-sm" data-e2e="pack-mine">{c.mine}</Link>;
  if (!orders.sellable.includes(packId)) return null;
  return <Link href={orderPath("pack", packId, { promo: code?.code ?? null })} className="btn btn-outline btn-sm" data-e2e="pack-buy">{c.buy}</Link>;
}

export function PacksNote({ slug, off }: { slug: string; off: string }) {
  const { locale } = useLocale();
  return <p className="sf-packs-note">{useOrders(slug) ? copy[locale].note : off}</p>;
}
