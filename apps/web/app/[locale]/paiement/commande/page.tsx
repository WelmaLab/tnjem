import { notFound } from "next/navigation";
import { paymentsEnabled } from "@tnajem/shared/payments";
import { PRODUCT_KINDS, type ProductKind } from "@tnajem/shared/card-payment";
import { SiteShell } from "@/components/SiteShell";
import { OrderInner } from "@/components/payment/OrderInner";

/* /<locale>/paiement/commande?type=pack|monthly|plan&id=…  — pending-list · 1.

   The page before « Payer par carte » for anything that is not a seat (a seat has
   /checkout). The URL only names the thing: the API gives its title and its price.
   REQUEST-TIME, and a 404 while payments are off, like the return page. */
export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default async function OrderPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!paymentsEnabled()) notFound();
  const sp = await props.searchParams;
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 64) : "");
  const kind = str(sp.type) as ProductKind;
  if (!PRODUCT_KINDS.includes(kind) || !str(sp.id)) notFound();
  return (
    <SiteShell>
      <section className="web-section tight">
        <div className="container container-narrow">
          <OrderInner ask={{ kind, id: str(sp.id), ...(kind === "plan" ? { period: str(sp.periode) === "an" ? "year" : "month" } : {}), promo: str(sp.promo) || null }} />
        </div>
      </section>
    </SiteShell>
  );
}
