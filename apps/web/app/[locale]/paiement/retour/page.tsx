import { notFound } from "next/navigation";
import { paymentsEnabled } from "@tnajem/shared/payments";
import { SiteShell } from "@/components/SiteShell";
import { PaymentReturn } from "@/components/payment/PaymentReturn";

/* /<locale>/paiement/retour?ref=<our order reference>[&issue=1]

   Where the bank's page sends the browser back (decision 15 Dec, Q1). The URL
   proves NOTHING: the page asks the API, which asks the bank with the order id WE
   stored and applies the paid rule (P2). A bare or foreign ref shows « no payment
   found » and confirms nothing (CTP-05). `issue=1` (the failUrl) only changes the
   wording while the check runs, never the result.

   REQUEST-TIME, and a 404 while payments are off — the route does not exist then. */
export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default async function PaymentReturnPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!paymentsEnabled()) notFound();
  const sp = await props.searchParams;
  const ref = typeof sp.ref === "string" ? sp.ref.slice(0, 64) : "";
  const issue = sp.issue === "1";
  return (
    <SiteShell>
      <section className="web-section tight">
        <div className="container container-narrow">
          <PaymentReturn reference={ref} issue={issue} />
        </div>
      </section>
    </SiteShell>
  );
}
