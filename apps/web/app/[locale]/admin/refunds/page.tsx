"use client";
import { useEffect, useState } from "react";
import { Link } from "@/components/Link";
import { AdminTabs } from "@/components/admin/AdminTabs";
import { Spinner } from "@/components/ui";
import { useLocale } from "@/components/LocaleProvider";
import { useToast } from "@/components/useToast";
import { SiteShell } from "@/components/SiteShell";
import { Shield } from "@/components/icons";
import { UserText } from "@/components/UserText";
import { listRefundsOwed, markRefundDone, type AdminRefund } from "@/app/actions-refunds";
import { formatInTunis } from "@tnajem/shared";
import { bilingual } from "@/lib/i18n";

/* /admin/refunds — the refunds still owed (review 18 Dec · H4, go-live blocker).

   A paid seat that was cancelled is owed back by hand, from the payment portal: this
   page lists each one with what the admin needs to find the order there (our
   reference and the bank's order id) and the amount to give back, then records
   « remboursé » — who and when, in the admin audit log. It decides nothing: who may
   see it is the API's answer, and it never talks to the bank. Oldest first. */

const copy = bilingual({
  fr: {
    eyebrow: "ADMIN",
    title: "Remboursements",
    lead: "Les places payées puis annulées : rembourse chaque montant depuis le portail de paiement, puis marque-le « remboursé ». Les plus anciennes d'abord.",
    capped: (n: number) => `Seuls les ${n} remboursements les plus anciens sont affichés.`,
    deniedTitle: "Accès réservé",
    deniedNote: "Cette page est réservée aux administrateurs.",
    signIn: "Se connecter",
    empty: "Aucun remboursement à faire.",
    toRefund: "À rembourser",
    paid: "Payé",
    order: "Notre référence",
    bankRef: "Référence de la banque",
    cls: "Séance",
    student: "Élève",
    since: "À rembourser depuis",
    mark: "Marquer « remboursé »",
    confirm: "Confirmer : c'est remboursé",
    cancel: "Annuler",
    saved: "Enregistré comme remboursé.",
    already: "Déjà marqué comme remboursé.",
    error: "Une erreur s'est produite. Réessaie.",
    reason: "Pourquoi",
    reasons: {
      cancelled: "Place payée puis annulée",
      "paid-not-usable": "Payée deux fois, ou annulée avant la fin du paiement", // pending-list · 1
      "paid-no-seat": "Payée alors que la place n'était plus disponible",
      "amount-mismatch": "La banque l'a dite payée, mais le montant, la devise ou la référence ne correspondent pas : vérifie dans le portail ce qui a été débité",
    } as Record<string, string>,
    checkPortal: "à vérifier dans le portail",
  },
  ar: {
    eyebrow: "أدمين",
    title: "الترجيع",
    lead: "البلايص اللي تخلّصت وبعد تبطّلت : رجّع كل مبلغ من بوّابة الخلاص، وبعد علّمو « ترجّع ». القدام هوما الأوّلين.",
    capped: (n: number) => `ظاهرين كان أقدم ${n} ترجيع.`,
    deniedTitle: "الدخول محجوز",
    deniedNote: "الصفحة هاذي محجوزة للأدمين برك.",
    signIn: "ادخل",
    empty: "ما فمّا حتى ترجيع لازم يتعمل.",
    toRefund: "لازم يترجّع",
    paid: "تخلّص",
    order: "المرجع متاعنا",
    bankRef: "مرجع البنك",
    cls: "الحصّة",
    student: "التلميذ",
    since: "لازم يترجّع من",
    mark: "علّم « ترجّع »",
    confirm: "أكّد : ترجّع",
    cancel: "لا",
    saved: "تسجّل اللي ترجّع.",
    already: "معلّم من قبل اللي ترجّع.",
    error: "صار مشكل. عاود.",
    reason: "علاش",
    reasons: {
      cancelled: "بلاصة تخلّصت وبعد تبطّلت",
      "paid-not-usable": "تخلّصت مرتين، ولا تبطّلت قبل ما يكمل الخلاص",
      "paid-no-seat": "تخلّصت والبلاصة ما عادش موجودة",
      "amount-mismatch": "البنك قال تخلّصت، أما المبلغ ولا العملة ولا المرجع موش كيف متاعنا : تثبّت في البوّابة شنوّة تنحّى",
    } as Record<string, string>,
    checkPortal: "تثبّت في البوّابة",
  },
});

export default function AdminRefundsPage() {
  const { locale } = useLocale();
  const c = copy[locale];
  const { toast, showToast } = useToast();
  const [checking, setChecking] = useState(true);
  const [admin, setAdmin] = useState(false);
  const [refunds, setRefunds] = useState<AdminRefund[]>([]);
  const [capped, setCapped] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  /* Who may see this page is the API's decision: "forbidden" to anyone who is not an admin. */
  useEffect(() => {
    let alive = true;
    listRefundsOwed()
      .then((res) => {
        if (!alive) return;
        setAdmin(res.ok);
        setRefunds(res.refunds ?? []);
        setCapped(res.capped && res.limit ? res.limit : null);
      })
      .catch(() => { if (alive) setAdmin(false); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, []);

  async function onDone(paymentId: string) {
    if (busy) return;
    setBusy(paymentId);
    try {
      const res = await markRefundDone(paymentId);
      if (res.ok || res.error === "already-done") {
        setRefunds((cur) => cur.filter((r) => r.paymentId !== paymentId));
        showToast(res.ok ? c.saved : c.already);
      } else {
        showToast(c.error);
      }
    } catch {
      showToast(c.error);
    } finally {
      setBusy(null);
      setConfirming(null);
    }
  }

  const when = (iso: string) =>
    formatInTunis(iso, locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <SiteShell>
      <section className="web-section tight">
        <div className="container container-narrow">
          <div className="mb-6">
            <span className="web-eyebrow inline-flex items-center gap-1.5 mb-2">
              <Shield className="w-4 h-4" />
              {c.eyebrow}
            </span>
            <h1 className="web-h2">{c.title}</h1>
            {!checking && admin && (
              <>
                <p className="muted mt-2 leading-[1.6]">{c.lead}</p>
                <AdminTabs current="refunds" />
              </>
            )}
          </div>

          {checking && (
            <div className="panel panel-pad grid place-items-center gap-3 text-center">
              <Spinner />
            </div>
          )}

          {!checking && !admin && (
            <div className="panel panel-pad grid place-items-center gap-3 text-center">
              <h2 className="font-display text-[22px]">{c.deniedTitle}</h2>
              <p className="muted leading-[1.6]">{c.deniedNote}</p>
              <Link href="/auth" className="btn btn-primary btn-sm">{c.signIn}</Link>
            </div>
          )}

          {!checking && admin && (
            <>
              {refunds.length === 0 && <p role="status" className="panel panel-pad muted">{c.empty}</p>}
              {capped !== null && <p className="muted text-[14px] mb-3">{c.capped(capped)}</p>}

              <ul className="flex flex-col gap-4" data-e2e="refunds-list">
                {refunds.map((r) => (
                  <li key={r.paymentId} className="panel panel-pad flex flex-col gap-3" data-e2e="refund-row" data-payment={r.paymentId}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="font-display text-[18px]">
                        {c.toRefund} : {r.refundDueTnd ? <span dir="ltr">{r.refundDueTnd} TND</span> : c.checkPortal}
                      </div>
                      <span className="muted text-[13px]">{c.since} {when(r.flaggedAt)}</span>
                    </div>
                    <dl className="grid gap-1.5 text-[14px]">
                      {r.refundReason && (
                        <div className="flex gap-2 flex-wrap" data-e2e="refund-reason"><dt className="font-bold">{c.reason}</dt><dd>{c.reasons[r.refundReason] ?? r.refundReason}</dd></div>
                      )}
                      <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.order}</dt><dd dir="ltr">{r.orderNumber ?? "—"}</dd></div>
                      <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.bankRef}</dt><dd dir="ltr">{r.providerRef ?? "—"}</dd></div>
                      <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.paid}</dt><dd><span dir="ltr">{r.amountTnd} TND</span>{r.paidAt ? ` · ${when(r.paidAt)}` : ""}</dd></div>
                      {r.classTitle && (
                        <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.cls}</dt><dd><UserText>{r.classTitle}</UserText>{r.classAt ? ` · ${when(r.classAt)}` : ""}</dd></div>
                      )}
                      {r.studentName && (
                        <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.student}</dt><dd><UserText>{r.studentName}</UserText></dd></div>
                      )}
                    </dl>
                    <div className="flex flex-wrap gap-2">
                      {confirming === r.paymentId ? (
                        <>
                          <button type="button" className="btn btn-primary btn-sm w-auto" disabled={busy === r.paymentId} onClick={() => void onDone(r.paymentId)} data-e2e="refund-confirm">
                            {c.confirm}
                          </button>
                          <button type="button" className="btn btn-outline btn-sm w-auto" disabled={busy === r.paymentId} onClick={() => setConfirming(null)}>
                            {c.cancel}
                          </button>
                        </>
                      ) : (
                        <button type="button" className="btn btn-outline btn-sm w-auto" onClick={() => setConfirming(r.paymentId)} data-e2e="refund-mark">
                          {c.mark}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>
      {toast}
    </SiteShell>
  );
}
